import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isModerationStatus,
  normalizeModerationPolicy,
  type BlockedPubkeyDTO,
  type ModerationAction,
  type ModerationAuditEntryDTO,
  type ModerationPolicy,
  type ModerationStatus,
} from './moderation.js';
import {
  NOSTR_KINDS,
  getAllTagValues,
  getTagValue,
  normalizePubkey,
  pubkeyToNpub,
  type NostrEvent,
} from './nostr.js';

export { DatabaseSync } from 'node:sqlite';

export const MODERATION_POLICY_META_KEY = 'moderation_policy';

/** Public event kinds eligible for NIP-50 SQLite FTS5 indexing (NEVER private kind: 1059!). */
export const SEARCH_INDEXED_KINDS: ReadonlySet<number> = new Set([
  NOSTR_KINDS.METADATA,
  NOSTR_KINDS.MERCHANT_STALL,
  NOSTR_KINDS.LISTING,
  NOSTR_KINDS.REVIEW,
  NOSTR_KINDS.REVIEW_REPLY,
]);

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
  id                TEXT PRIMARY KEY,
  pubkey            TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  kind              INTEGER NOT NULL,
  d_tag             TEXT,
  tags_json         TEXT NOT NULL,
  content           TEXT NOT NULL,
  sig               TEXT NOT NULL,
  raw_json          TEXT NOT NULL,
  moderation_status TEXT NOT NULL DEFAULT 'approved',
  moderated_by      TEXT,
  moderated_at      INTEGER,
  moderation_reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_events_kind_created_id ON events(kind, created_at DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_events_pubkey_kind ON events(pubkey, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_addressable ON events(pubkey, kind, d_tag) WHERE d_tag IS NOT NULL;

CREATE TABLE IF NOT EXISTS event_tags (
  event_id   TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tag_name   TEXT NOT NULL COLLATE BINARY,
  tag_value  TEXT NOT NULL COLLATE BINARY
);

CREATE INDEX IF NOT EXISTS idx_event_tags_lookup ON event_tags(tag_name, tag_value, event_id);
CREATE INDEX IF NOT EXISTS idx_event_tags_event ON event_tags(event_id);

CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  event_id UNINDEXED,
  kind UNINDEXED,
  title,
  summary,
  tags_text,
  content,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS deleted_events (
  target_id     TEXT PRIMARY KEY,
  author_pubkey TEXT NOT NULL,
  deletion_id   TEXT NOT NULL,
  deleted_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blossom_blobs (
  sha256      TEXT PRIMARY KEY,
  pubkey      TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  size        INTEGER NOT NULL,
  extension   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  uploaded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blossom_blobs_pubkey_uploaded
  ON blossom_blobs(pubkey, uploaded_at DESC);

CREATE TABLE IF NOT EXISTS kv_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS moderation_log (
  id              TEXT PRIMARY KEY,
  target_type     TEXT NOT NULL,
  target_id       TEXT NOT NULL,
  action          TEXT NOT NULL,
  actor_type      TEXT NOT NULL,
  actor_id        TEXT NOT NULL,
  reason          TEXT NOT NULL DEFAULT '',
  previous_status TEXT,
  new_status      TEXT,
  metadata_json   TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_moderation_log_created
  ON moderation_log(created_at DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_moderation_log_target
  ON moderation_log(target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS blocked_pubkeys (
  pubkey     TEXT PRIMARY KEY,
  reason     TEXT NOT NULL DEFAULT '',
  blocked_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  scopes_json  TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_api_keys_created
  ON api_keys(created_at DESC);
`;

interface TableColumnInfoRow {
  name: string;
}

const EVENTS_MODERATION_COLUMNS: ReadonlyArray<{ name: string; ddl: string }> = [
  {
    name: 'moderation_status',
    ddl: "ALTER TABLE events ADD COLUMN moderation_status TEXT NOT NULL DEFAULT 'approved'",
  },
  {
    name: 'moderated_by',
    ddl: 'ALTER TABLE events ADD COLUMN moderated_by TEXT',
  },
  {
    name: 'moderated_at',
    ddl: 'ALTER TABLE events ADD COLUMN moderated_at INTEGER',
  },
  {
    name: 'moderation_reason',
    ddl: "ALTER TABLE events ADD COLUMN moderation_reason TEXT NOT NULL DEFAULT ''",
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  // Idempotent in-place column upgrade for existing pre-moderation databases
  const columns = new Set(
    (db.prepare('PRAGMA table_info(events)').all() as unknown as TableColumnInfoRow[]).map(
      (col) => col.name,
    ),
  );
  for (const col of EVENTS_MODERATION_COLUMNS) {
    if (!columns.has(col.name)) {
      db.exec(col.ddl);
    }
  }

  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_events_moderation ON events(moderation_status, kind, created_at DESC);',
  );
}

/**
 * Open a SQLite database via Node's built-in `node:sqlite` (`DatabaseSync`),
 * enabling WAL mode (for file-backed DBs), foreign keys, and idempotent schema migrations.
 */
export function openDatabase(dbPath: string): DatabaseSync {
  const isMemory = dbPath === ':memory:' || dbPath.startsWith('file::memory:');
  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  runMigrations(db);
  return db;
}

// ---------------------------------------------------------------------------
// Moderation Policy, Blocked Pubkeys & Audit Log DB Helpers
// ---------------------------------------------------------------------------

/**
 * Read active marketplace moderation policy from `kv_meta` (`moderation_policy`),
 * falling back to `defaults` and then `DEFAULT_MODERATION_POLICY`
 * (`listingsRequireApproval: true`, `stallsRequireApproval: false`, `reviewsRequireApproval: false`).
 */
export function getModerationPolicy(
  db: DatabaseSync,
  defaults?: Partial<ModerationPolicy>,
): ModerationPolicy {
  const row = db
    .prepare('SELECT value FROM kv_meta WHERE key = ? LIMIT 1')
    .get(MODERATION_POLICY_META_KEY) as { value: string } | undefined;

  if (!row || typeof row.value !== 'string') {
    return normalizeModerationPolicy(undefined, defaults);
  }

  try {
    const parsed = JSON.parse(row.value) as Partial<ModerationPolicy>;
    return normalizeModerationPolicy(parsed, defaults);
  } catch {
    return normalizeModerationPolicy(undefined, defaults);
  }
}

/**
 * Persist an updated marketplace moderation policy patch in `kv_meta` (`moderation_policy`)
 * and return the resolved `ModerationPolicy`.
 */
export function setModerationPolicy(
  db: DatabaseSync,
  patch: Partial<ModerationPolicy>,
  defaults?: Partial<ModerationPolicy>,
): ModerationPolicy {
  const current = getModerationPolicy(db, defaults);
  const next = normalizeModerationPolicy(patch, current);
  db.prepare(
    `INSERT INTO kv_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(MODERATION_POLICY_META_KEY, JSON.stringify(next));
  return next;
}

/** Check whether a pubkey (hex or npub) is currently listed in SQLite `blocked_pubkeys`. */
export function isPubkeyBlockedInDb(db: DatabaseSync, pubkey: string): boolean {
  const norm = normalizePubkey(pubkey);
  if (!norm) return false;
  const row = db
    .prepare('SELECT 1 AS found FROM blocked_pubkeys WHERE pubkey = ? LIMIT 1')
    .get(norm) as { found: number } | undefined;
  return row !== undefined;
}

export interface UpsertBlockedPubkeyInput {
  pubkey: string;
  reason?: string;
  blockedBy: string;
  createdAt?: number;
}

/** Add or update a blocked pubkey entry in SQLite `blocked_pubkeys`. */
export function upsertBlockedPubkey(
  db: DatabaseSync,
  input: UpsertBlockedPubkeyInput,
): BlockedPubkeyDTO {
  const norm = normalizePubkey(input.pubkey);
  if (!norm) {
    throw new Error(`Invalid pubkey: ${input.pubkey}`);
  }
  const reason = (input.reason ?? '').trim();
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO blocked_pubkeys (pubkey, reason, blocked_by, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET
       reason = excluded.reason,
       blocked_by = excluded.blocked_by,
       created_at = excluded.created_at`,
  ).run(norm, reason, input.blockedBy, createdAt);

  return {
    pubkey: norm,
    npub: pubkeyToNpub(norm),
    reason,
    blockedBy: input.blockedBy,
    createdAt,
  };
}

/** Remove a pubkey from SQLite `blocked_pubkeys`. Returns `true` if a row was removed. */
export function removeBlockedPubkey(db: DatabaseSync, pubkey: string): boolean {
  const norm = normalizePubkey(pubkey);
  if (!norm) return false;
  const result = db.prepare('DELETE FROM blocked_pubkeys WHERE pubkey = ?').run(norm);
  return Number(result.changes) > 0;
}

interface BlockedPubkeyRow {
  pubkey: string;
  reason: string;
  blocked_by: string;
  created_at: number;
}

/** List all dynamically blocked pubkeys from SQLite `blocked_pubkeys`, newest first. */
export function listBlockedPubkeys(db: DatabaseSync): BlockedPubkeyDTO[] {
  const rows = db
    .prepare(
      'SELECT pubkey, reason, blocked_by, created_at FROM blocked_pubkeys ORDER BY created_at DESC, pubkey ASC',
    )
    .all() as unknown as BlockedPubkeyRow[];
  return rows.map((row) => ({
    pubkey: row.pubkey,
    npub: pubkeyToNpub(row.pubkey),
    reason: row.reason ?? '',
    blockedBy: row.blocked_by,
    createdAt: Number(row.created_at),
  }));
}

export interface AppendModerationLogInput {
  id?: string;
  targetType: string;
  targetId: string;
  action: ModerationAction | (string & {});
  actorType: string;
  actorId: string;
  reason?: string;
  previousStatus?: ModerationStatus | null;
  newStatus?: ModerationStatus | null;
  metadata?: Record<string, unknown>;
  createdAt?: number;
}

/** Append an immutable audit entry to `moderation_log`. */
export function appendModerationLog(
  db: DatabaseSync,
  entry: AppendModerationLogInput,
): ModerationAuditEntryDTO {
  const id = entry.id?.trim() || randomUUID();
  const reason = (entry.reason ?? '').trim();
  const previousStatus = entry.previousStatus ?? null;
  const newStatus = entry.newStatus ?? null;
  const metadata = entry.metadata ?? {};
  const metadataJson = JSON.stringify(metadata);
  const createdAt = entry.createdAt ?? Math.floor(Date.now() / 1000);

  db.prepare(
    `INSERT INTO moderation_log
       (id, target_type, target_id, action, actor_type, actor_id, reason, previous_status, new_status, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    entry.targetType,
    entry.targetId,
    entry.action,
    entry.actorType,
    entry.actorId,
    reason,
    previousStatus,
    newStatus,
    metadataJson,
    createdAt,
  );

  return {
    id,
    targetType: entry.targetType,
    targetId: entry.targetId,
    action: entry.action,
    actorType: entry.actorType,
    actorId: entry.actorId,
    reason,
    previousStatus,
    newStatus,
    metadata,
    createdAt,
  };
}

interface ModerationLogRow {
  id: string;
  target_type: string;
  target_id: string;
  action: string;
  actor_type: string;
  actor_id: string;
  reason: string;
  previous_status: string | null;
  new_status: string | null;
  metadata_json: string;
  created_at: number;
}

export interface ListModerationLogOptions {
  targetType?: string;
  targetId?: string;
  action?: string;
  actorId?: string;
  limit?: number;
  offset?: number;
}

/** Query paginated audit entries from `moderation_log`, newest first. */
export function listModerationLog(
  db: DatabaseSync,
  options: ListModerationLogOptions = {},
): ModerationAuditEntryDTO[] {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (options.targetType) {
    conditions.push('target_type = ?');
    params.push(options.targetType);
  }
  if (options.targetId) {
    conditions.push('target_id = ?');
    params.push(options.targetId);
  }
  if (options.action) {
    conditions.push('action = ?');
    params.push(options.action);
  }
  if (options.actorId) {
    conditions.push('actor_id = ?');
    params.push(options.actorId);
  }

  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 50), 200));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `SELECT id, target_type, target_id, action, actor_type, actor_id, reason, previous_status, new_status, metadata_json, created_at
    FROM moderation_log ${whereClause}
    ORDER BY created_at DESC, id ASC
    LIMIT ? OFFSET ?`;

  const rows = db.prepare(sql).all(...params, limit, offset) as unknown as ModerationLogRow[];
  return rows.map((row) => {
    let metadata: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.metadata_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
    return {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      action: row.action,
      actorType: row.actor_type,
      actorId: row.actor_id,
      reason: row.reason ?? '',
      previousStatus: isModerationStatus(row.previous_status) ? row.previous_status : null,
      newStatus: isModerationStatus(row.new_status) ? row.new_status : null,
      metadata,
      createdAt: Number(row.created_at),
    };
  });
}

// ---------------------------------------------------------------------------
// NIP-50 SQLite FTS5 Search Indexing
// ---------------------------------------------------------------------------

function extractSearchFields(event: NostrEvent): {
  title: string;
  summary: string;
  tagsText: string;
  content: string;
} {
  if (event.kind === NOSTR_KINDS.METADATA) {
    try {
      const meta = JSON.parse(event.content) as Record<string, unknown>;
      const name = typeof meta.name === 'string' ? meta.name : '';
      const displayName = typeof meta.display_name === 'string' ? meta.display_name : '';
      const about = typeof meta.about === 'string' ? meta.about : '';
      const nip05 = typeof meta.nip05 === 'string' ? meta.nip05 : '';
      return {
        title: [displayName, name].filter(Boolean).join(' '),
        summary: nip05,
        tagsText: '',
        content: about,
      };
    } catch {
      return { title: '', summary: '', tagsText: '', content: '' };
    }
  }

  const title = getTagValue(event.tags, 'title') ?? getTagValue(event.tags, 'name') ?? '';
  const summary = getTagValue(event.tags, 'summary') ?? '';

  const tagParts: string[] = [];
  for (const tagName of [
    't',
    'category',
    'type',
    'location',
    'condition',
    'turnaround',
    'deliverable',
    'rail',
    'status',
    'shipping_origin',
  ]) {
    tagParts.push(...getAllTagValues(event.tags, tagName));
  }
  for (const tag of event.tags) {
    if (!Array.isArray(tag)) continue;
    if (tag[0] === 'spec') {
      if (typeof tag[1] === 'string') tagParts.push(tag[1]);
      if (typeof tag[2] === 'string') tagParts.push(tag[2]);
    } else if (tag[0] === 'shipping') {
      if (typeof tag[2] === 'string') tagParts.push(tag[2]); // zone name
      if (typeof tag[4] === 'string') tagParts.push(tag[4].replace(/,/g, ' ')); // regions
    }
  }

  return {
    title,
    summary,
    tagsText: tagParts.filter(Boolean).join(' '),
    content: typeof event.content === 'string' ? event.content : '',
  };
}

/**
 * Remove an event from the `events_fts` full-text index.
 */
export function deleteEventFromSearch(db: DatabaseSync, eventId: string): void {
  const stmt = db.prepare('DELETE FROM events_fts WHERE event_id = ?');
  stmt.run(eventId);
}

/**
 * Index (or re-index) a public Nostr event into `events_fts` for NIP-50 search.
 * Strictly ignores private/encrypted event kinds (e.g. `kind: 1059` gift wraps).
 */
export function indexEventForSearch(db: DatabaseSync, event: NostrEvent): boolean {
  deleteEventFromSearch(db, event.id);
  if (!SEARCH_INDEXED_KINDS.has(event.kind)) {
    return false;
  }
  const fields = extractSearchFields(event);
  const stmt = db.prepare(
    'INSERT INTO events_fts (event_id, kind, title, summary, tags_text, content) VALUES (?, ?, ?, ?, ?, ?)',
  );
  stmt.run(event.id, event.kind, fields.title, fields.summary, fields.tagsText, fields.content);
  return true;
}

/**
 * Sanitize an arbitrary NIP-50 `search` query string into a safe SQLite FTS5
 * MATCH expression using quoted prefix tokens (preventing FTS5 syntax errors).
 * Returns `null` if no searchable terms remain.
 */
export function buildFts5Query(rawSearch: string): string | null {
  if (typeof rawSearch !== 'string') return null;
  const tokens = rawSearch
    .trim()
    .split(/[\s,.;:!?()[\]{}"'`~^*|\\/<>@#$%&=+]+/)
    .map((t) => t.replace(/^-+|-+$/g, '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 16);

  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');
}

/**
 * Query `events_fts` using a sanitized NIP-50 query and return matching event IDs ordered
 * by BM25 relevance (optionally restricted to specific kinds).
 */
export function searchEventsFts(
  db: DatabaseSync,
  rawSearch: string,
  options?: { kinds?: readonly number[]; limit?: number },
): string[] {
  const ftsQuery = buildFts5Query(rawSearch);
  if (!ftsQuery) return [];
  const limit = Math.max(1, Math.min(options?.limit ?? 200, 1000));

  if (options?.kinds && options.kinds.length > 0) {
    const placeholders = options.kinds.map(() => '?').join(', ');
    const stmt = db.prepare(
      `SELECT event_id FROM events_fts
       WHERE events_fts MATCH ? AND kind IN (${placeholders})
       ORDER BY bm25(events_fts, 0.0, 0.0, 5.0, 3.0, 2.0, 1.0)
       LIMIT ?`,
    );
    const rows = stmt.all(ftsQuery, ...options.kinds, limit) as Array<{ event_id: string }>;
    return rows.map((r) => r.event_id);
  }

  const stmt = db.prepare(
    `SELECT event_id FROM events_fts
     WHERE events_fts MATCH ?
     ORDER BY bm25(events_fts, 0.0, 0.0, 5.0, 3.0, 2.0, 1.0)
     LIMIT ?`,
  );
  const rows = stmt.all(ftsQuery, limit) as Array<{ event_id: string }>;
  return rows.map((r) => r.event_id);
}
