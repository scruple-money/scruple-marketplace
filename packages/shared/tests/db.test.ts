import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  API_KEY_SCOPES,
  DEFAULT_MODERATION_POLICY,
  MODERATION_ACTIONS,
  MODERATION_STATUSES,
  NOSTR_KINDS,
  buildListingTemplate,
  buildStallTemplate,
  isApiKeyScope,
  isModerationAction,
  isModerationStatus,
  normalizeModerationPolicy,
  parseModerationEventPayload,
  pubkeyToNpub,
} from '../src/index.js';
import {
  DatabaseSync,
  appendModerationLog,
  buildFts5Query,
  deleteEventFromSearch,
  getModerationPolicy,
  indexEventForSearch,
  isPubkeyBlockedInDb,
  listBlockedPubkeys,
  listModerationLog,
  openDatabase,
  removeBlockedPubkey,
  runMigrations,
  searchEventsFts,
  setModerationPolicy,
  upsertBlockedPubkey,
} from '../src/db.js';

describe('SQLite Database Migrations & NIP-50 FTS5 Search', () => {
  const merchantSk = generateSecretKey();
  const recipientPk = getPublicKey(generateSecretKey());

  it('creates all required tables idempotently and supports WAL on disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scruple-mkt-db-'));
    try {
      const dbPath = join(dir, 'marketplace.db');
      const db = openDatabase(dbPath);
      // Idempotent second migration pass
      runMigrations(db);

      const tables = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all() as Array<{ name: string }>
      ).map((r) => r.name);

      expect(tables).toContain('events');
      expect(tables).toContain('event_tags');
      expect(tables).toContain('events_fts');
      expect(tables).toContain('deleted_events');
      expect(tables).toContain('blossom_blobs');
      expect(tables).toContain('kv_meta');
      expect(tables).toContain('moderation_log');
      expect(tables).toContain('blocked_pubkeys');
      expect(tables).toContain('api_keys');

      const eventCols = (
        db.prepare('PRAGMA table_info(events)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(eventCols).toEqual(
        expect.arrayContaining([
          'moderation_status',
          'moderated_by',
          'moderated_at',
          'moderation_reason',
        ]),
      );

      const indexes = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(indexes).toContain('idx_events_moderation');

      const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      expect(mode.journal_mode.toLowerCase()).toBe('wal');

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upgrades pre-moderation legacy events table in-place idempotently', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE events (
          id         TEXT PRIMARY KEY,
          pubkey     TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          kind       INTEGER NOT NULL,
          d_tag      TEXT,
          tags_json  TEXT NOT NULL,
          content    TEXT NOT NULL,
          sig        TEXT NOT NULL,
          raw_json   TEXT NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO events (id, pubkey, created_at, kind, d_tag, tags_json, content, sig, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('a'.repeat(64), 'b'.repeat(64), 1750000000, 30402, 'legacy', '[]', 'legacy', 'c'.repeat(128), '{}');

      // Run migration twice to prove idempotency
      runMigrations(db);
      runMigrations(db);

      const row = db
        .prepare(
          'SELECT moderation_status, moderated_by, moderated_at, moderation_reason FROM events WHERE id = ?',
        )
        .get('a'.repeat(64)) as {
        moderation_status: string;
        moderated_by: string | null;
        moderated_at: number | null;
        moderation_reason: string;
      };
      expect(row).toEqual({
        moderation_status: 'approved',
        moderated_by: null,
        moderated_at: null,
        moderation_reason: '',
      });
    } finally {
      db.close();
    }
  });

  it('persists moderation policy, dynamic blocked pubkeys, and audit log entries cleanly', () => {
    const db = openDatabase(':memory:');
    try {
      const targetPk = getPublicKey(generateSecretKey());
      const adminPk = getPublicKey(generateSecretKey());

      // Defaults: listings require approval (zero auto-posting)
      expect(DEFAULT_MODERATION_POLICY).toEqual({
        listingsRequireApproval: true,
        stallsRequireApproval: false,
        reviewsRequireApproval: false,
      });
      expect(getModerationPolicy(db)).toEqual(DEFAULT_MODERATION_POLICY);
      expect(getModerationPolicy(db, { stallsRequireApproval: true })).toEqual({
        listingsRequireApproval: true,
        stallsRequireApproval: true,
        reviewsRequireApproval: false,
      });

      const updated = setModerationPolicy(db, {
        stallsRequireApproval: true,
        reviewsRequireApproval: true,
      });
      expect(updated).toEqual({
        listingsRequireApproval: true,
        stallsRequireApproval: true,
        reviewsRequireApproval: true,
      });
      expect(getModerationPolicy(db)).toEqual(updated);

      // Dynamic blocked_pubkeys (hex + npub)
      expect(isPubkeyBlockedInDb(db, targetPk)).toBe(false);
      const blocked = upsertBlockedPubkey(db, {
        pubkey: pubkeyToNpub(targetPk),
        reason: 'Counterfeit listings',
        blockedBy: adminPk,
        createdAt: 1750000100,
      });
      expect(blocked.pubkey).toBe(targetPk);
      expect(blocked.npub).toBe(pubkeyToNpub(targetPk));
      expect(isPubkeyBlockedInDb(db, targetPk)).toBe(true);
      expect(isPubkeyBlockedInDb(db, pubkeyToNpub(targetPk))).toBe(true);
      expect(listBlockedPubkeys(db)).toHaveLength(1);
      expect(removeBlockedPubkey(db, targetPk)).toBe(true);
      expect(isPubkeyBlockedInDb(db, targetPk)).toBe(false);
      expect(removeBlockedPubkey(db, targetPk)).toBe(false);

      // Audit log append + query
      const e1 = appendModerationLog(db, {
        targetType: 'event',
        targetId: '1'.repeat(64),
        action: 'approve',
        actorType: 'mcp',
        actorId: 'agent-key-1',
        reason: 'Passed policy check',
        previousStatus: 'pending',
        newStatus: 'approved',
        metadata: { kind: 30402 },
        createdAt: 1750000200,
      });
      const e2 = appendModerationLog(db, {
        targetType: 'pubkey',
        targetId: targetPk,
        action: 'ban_pubkey',
        actorType: 'admin',
        actorId: adminPk,
        reason: 'Spam',
        createdAt: 1750000300,
      });
      expect(e1.metadata).toEqual({ kind: 30402 });
      const allLogs = listModerationLog(db);
      expect(allLogs.map((l) => l.id)).toEqual([e2.id, e1.id]);
      expect(listModerationLog(db, { action: 'approve' }).map((l) => l.id)).toEqual([e1.id]);

      // Browser-safe constants & helpers
      expect(MODERATION_STATUSES).toEqual(['pending', 'approved', 'rejected', 'removed']);
      expect(API_KEY_SCOPES).toContain('mcp:access');
      expect(MODERATION_ACTIONS).toContain('approve');
      expect(isModerationStatus('pending')).toBe(true);
      expect(isModerationStatus('unknown')).toBe(false);
      expect(isApiKeyScope('moderation:write')).toBe(true);
      expect(isModerationAction('ban_pubkey')).toBe(true);
      expect(normalizeModerationPolicy({ listingsRequireApproval: false }).listingsRequireApproval).toBe(false);

      const sampleListing = finalizeEvent(
        buildListingTemplate({
          slug: 'test-mod-item',
          title: 'Moderation Test Item',
          description: 'Checking payload parser',
          listingType: 'digital',
          category: 'digital-downloads',
          priceGrains: 100_000_000,
          acceptedRails: ['xsl-ecash'],
        }),
        merchantSk,
      );
      expect(parseModerationEventPayload(sampleListing).parsedListing?.slug).toBe('test-mod-item');
    } finally {
      db.close();
    }
  });

  it('indexes public listings/stalls into FTS5, supports safe NIP-50 queries, and NEVER indexes kind 1059', () => {
    const db = openDatabase(':memory:');
    try {
      const listing = finalizeEvent(
        buildListingTemplate({
          slug: 'sqisign-hardware-signer',
          title: 'Air-Gapped SQIsign Hardware Signer',
          summary: 'Offline post-quantum cold vault signer with QR camera',
          description: 'Built for Scruple xsl2 multisig cold storage and air-gapped refills.',
          listingType: 'physical',
          category: 'hardware-electronics',
          priceGrains: 350_000_000,
          acceptedRails: ['xsl-l1', 'xsl-ecash'],
          specs: [{ label: 'Display', value: 'E-Ink 2.9 inch' }],
          tags: ['post-quantum', 'cold-wallet'],
        }),
        merchantSk,
      );

      const stall = finalizeEvent(
        buildStallTemplate({
          name: 'Copper & Ink Press',
          tagline: 'Letterpress zines and cryptography books',
          description: 'Printed on archival cotton stock.',
        }),
        merchantSk,
      );

      const giftWrap = finalizeEvent(
        {
          kind: NOSTR_KINDS.GIFT_WRAP,
          created_at: Math.floor(Date.now() / 1000),
          tags: [['p', recipientPk]],
          content: 'secret-sqisign-shipping-address-never-index',
        },
        generateSecretKey(),
      );

      expect(indexEventForSearch(db, listing)).toBe(true);
      expect(indexEventForSearch(db, stall)).toBe(true);
      // Privacy invariant: kind 1059 must NEVER enter FTS5
      expect(indexEventForSearch(db, giftWrap)).toBe(false);

      // Search matches title, spec, tags, and prefix
      expect(searchEventsFts(db, 'sqisign')).toEqual([listing.id]);
      expect(searchEventsFts(db, 'e-ink cold')).toEqual([listing.id]);
      expect(searchEventsFts(db, 'letterpress', { kinds: [NOSTR_KINDS.MERCHANT_STALL] })).toEqual([
        stall.id,
      ]);
      // Must NOT leak kind 1059 content
      expect(searchEventsFts(db, 'never-index')).toEqual([]);

      // Sanitizer prevents FTS5 syntax errors on hostile inputs
      expect(buildFts5Query('"""(OR) NEAR/5 *foo:bar^baz***')).toBe('"OR"* "NEAR"* "5"* "foo"* "bar"* "baz"*');
      expect(buildFts5Query('   ***   ')).toBeNull();
      expect(() => searchEventsFts(db, 'title:((foo OR "bar')).not.toThrow();

      // Deletion removes event from FTS5
      deleteEventFromSearch(db, listing.id);
      expect(searchEventsFts(db, 'sqisign')).toEqual([]);
    } finally {
      db.close();
    }
  });
});
