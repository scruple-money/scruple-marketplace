import type { BlossomModule, ListAllBlobsOptions } from '@scruple-marketplace/blossom';
import type { ModerationQueueFilter, RelayModule } from '@scruple-marketplace/relay';
import {
  NOSTR_KINDS,
  createEmptyModerationCounts,
  isModerationStatus,
  normalizePubkey,
  parseStallEvent,
  pubkeyToNpub,
  type AdminMerchantSummaryDTO,
  type AdminStatsDTO,
  type ApiKeyRecordDTO,
  type BlockedPubkeyDTO,
  type BlossomBlobAdminDTO,
  type CreatedApiKeyDTO,
  type MerchantSubmissionDTO,
  type ModerationAuditEntryDTO,
  type ModerationPolicy,
  type ModerationQueueItemDTO,
  type ModerationStatus,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import {
  appendModerationLog,
  getModerationPolicy,
  isPubkeyBlockedInDb,
  listBlockedPubkeys as listBlockedPubkeysInDb,
  listModerationLog,
  removeBlockedPubkey,
  setModerationPolicy,
  upsertBlockedPubkey,
  type DatabaseSync,
  type ListModerationLogOptions,
} from '@scruple-marketplace/shared/db';
import type { ApiKeyService, CreateApiKeyInput } from './api-keys.js';

const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;

export class ModerationValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = 'validation_error') {
    super(message);
    this.name = 'ModerationValidationError';
    this.code = code;
  }
}

export interface ModerationActor {
  actorType: 'admin' | 'api_key' | 'mcp';
  actorId: string;
  pubkey?: string | null;
  keyId?: string;
  keyName?: string;
}

export interface EventInspectionResult {
  item: ModerationQueueItemDTO;
  authorHistory: MerchantSubmissionDTO[];
  auditLog: ModerationAuditEntryDTO[];
  blocked: boolean;
}

export interface EventTransitionResult {
  ok: true;
  item: ModerationQueueItemDTO;
  previousStatus: ModerationStatus;
}

export interface BanPubkeyResult {
  ok: true;
  blocked: BlockedPubkeyDTO;
  removedEventsCount: number;
}

export interface UnbanPubkeyResult {
  ok: true;
  unblocked: boolean;
  staticConfig: boolean;
}

export interface DeleteBlobResult {
  ok: true;
  deleted: boolean;
}

export interface UpdatePolicyResult {
  ok: true;
  policy: ModerationPolicy;
}

export interface ModerationServiceOptions {
  db: DatabaseSync;
  relay: RelayModule;
  blossom: BlossomModule;
  apiKeys: ApiKeyService;
  staticBlockedPubkeys?: readonly string[];
  defaultPolicy?: Partial<ModerationPolicy>;
  nowSeconds?: () => number;
}

interface RawEventRow {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  raw_json: string;
  moderation_status: string;
}

/**
 * Unified non-custodial moderation engine backing BOTH the Admin REST API (`/api/admin/*`)
 * and the Native Streamable HTTP MCP Server (`/mcp`).
 *
 * Strictly excludes private `kind: 1059` gift wraps from all inspection, queue, and bulk actions.
 */
export class ModerationService {
  private readonly db: DatabaseSync;
  private readonly relay: RelayModule;
  private readonly blossom: BlossomModule;
  private readonly apiKeys: ApiKeyService;
  private readonly staticBlockedPubkeys: Set<string>;
  private readonly defaultPolicy?: Partial<ModerationPolicy>;
  private readonly nowSeconds: () => number;

  constructor(options: ModerationServiceOptions) {
    this.db = options.db;
    this.relay = options.relay;
    this.blossom = options.blossom;
    this.apiKeys = options.apiKeys;
    this.staticBlockedPubkeys = new Set<string>();
    for (const raw of options.staticBlockedPubkeys ?? []) {
      const norm = normalizePubkey(raw);
      if (norm) this.staticBlockedPubkeys.add(norm);
    }
    this.defaultPolicy = options.defaultPolicy;
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  private buildActorMeta(
    actor: ModerationActor,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      ...extra,
      ...(actor.keyId ? { keyId: actor.keyId } : {}),
      ...(actor.keyName ? { keyName: actor.keyName } : {}),
      ...(actor.pubkey ? { actorPubkey: actor.pubkey } : {}),
    };
  }

  isPubkeyBlocked(pubkey: string): boolean {
    const norm = normalizePubkey(pubkey);
    if (!norm) return false;
    return this.staticBlockedPubkeys.has(norm) || isPubkeyBlockedInDb(this.db, norm);
  }

  getPolicy(): ModerationPolicy {
    return getModerationPolicy(this.db, this.defaultPolicy);
  }

  updatePolicy(
    patch: Partial<ModerationPolicy>,
    actor: ModerationActor,
  ): UpdatePolicyResult {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new ModerationValidationError('Policy update payload must be an object.');
    }

    const sanitized: Partial<ModerationPolicy> = {};
    let hasField = false;

    for (const key of [
      'listingsRequireApproval',
      'stallsRequireApproval',
      'reviewsRequireApproval',
    ] as const) {
      if (patch[key] !== undefined) {
        if (typeof patch[key] !== 'boolean') {
          throw new ModerationValidationError(`${key} must be a boolean.`);
        }
        sanitized[key] = patch[key];
        hasField = true;
      }
    }

    if (!hasField) {
      throw new ModerationValidationError(
        'Provide at least one policy field: listingsRequireApproval, stallsRequireApproval, or reviewsRequireApproval.',
      );
    }

    const previous = this.getPolicy();
    const policy = setModerationPolicy(this.db, sanitized, this.defaultPolicy);

    appendModerationLog(this.db, {
      targetType: 'settings',
      targetId: 'moderation_policy',
      action: 'update_settings',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: 'Updated marketplace moderation policy',
      metadata: this.buildActorMeta(actor, { previous, next: policy }),
      createdAt: this.nowSeconds(),
    });

    return { ok: true, policy };
  }

  getStats(): AdminStatsDTO {
    const breakdown = this.relay.eventStore.countByModerationStatus();
    const relayStats = this.relay.getStats();
    const blossomStats = this.blossom.getStats();
    return {
      policy: this.getPolicy(),
      counts: breakdown.all,
      listingsByStatus: breakdown.listings,
      stallsByStatus: breakdown.stalls,
      reviewsByStatus: breakdown.reviews,
      totalPublicEvents: breakdown.totalPublicEvents,
      activeApprovedListings: breakdown.activeApprovedListings,
      merchantCount: breakdown.merchantCount,
      blockedPubkeysCount: this.listBlockedPubkeys().length,
      activeApiKeysCount: this.apiKeys.countActiveApiKeys(),
      blossomBlobCount: blossomStats.blobCount,
      connectedClients: relayStats.connectedClients,
    };
  }

  listQueue(filter: ModerationQueueFilter = {}): {
    items: ModerationQueueItemDTO[];
    total: number;
  } {
    return this.relay.eventStore.listModerationQueue(filter);
  }

  inspectEvent(eventId: string): EventInspectionResult | null {
    const normId = eventId.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(normId)) {
      return null;
    }

    const item = this.relay.eventStore.getEventWithModeration(normId);
    if (!item) return null;

    const authorHistory = this.relay.eventStore.getAuthorSubmissions(item.pubkey, [
      NOSTR_KINDS.LISTING,
      NOSTR_KINDS.MERCHANT_STALL,
    ]);
    const auditLog = listModerationLog(this.db, {
      targetType: 'event',
      targetId: item.eventId,
      limit: 50,
    });
    const blocked = this.isPubkeyBlocked(item.pubkey);

    return { item, authorHistory, auditLog, blocked };
  }

  approveEvent(
    eventId: string,
    actor: ModerationActor,
    reason?: string,
  ): EventTransitionResult | null {
    const normId = eventId.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(normId)) {
      throw new ModerationValidationError('eventId must be a 64-character hex string.');
    }

    const nowSec = this.nowSeconds();
    const trimmedReason = (reason ?? '').trim();
    const result = this.relay.eventStore.setModerationStatus(normId, 'approved', {
      moderatedBy: actor.actorId,
      reason: trimmedReason,
      nowSec,
    });
    if (!result) return null;

    appendModerationLog(this.db, {
      targetType: 'event',
      targetId: result.event.id,
      action: 'approve',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: trimmedReason,
      previousStatus: result.previousStatus,
      newStatus: 'approved',
      metadata: this.buildActorMeta(actor, {
        kind: result.event.kind,
        pubkey: result.event.pubkey,
        dTag: result.item.dTag,
      }),
      createdAt: nowSec,
    });

    // Immediately broadcast newly approved listing/stall/review to live public WS subscribers!
    this.relay.publishApprovedEvent(result.event);

    return {
      ok: true,
      item: result.item,
      previousStatus: result.previousStatus,
    };
  }

  rejectEvent(
    eventId: string,
    actor: ModerationActor,
    reason: string,
  ): EventTransitionResult | null {
    const normId = eventId.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(normId)) {
      throw new ModerationValidationError('eventId must be a 64-character hex string.');
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new ModerationValidationError('A non-empty rejection reason is required.');
    }

    const nowSec = this.nowSeconds();
    const result = this.relay.eventStore.setModerationStatus(normId, 'rejected', {
      moderatedBy: actor.actorId,
      reason: trimmedReason,
      nowSec,
    });
    if (!result) return null;

    appendModerationLog(this.db, {
      targetType: 'event',
      targetId: result.event.id,
      action: 'reject',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: trimmedReason,
      previousStatus: result.previousStatus,
      newStatus: 'rejected',
      metadata: this.buildActorMeta(actor, {
        kind: result.event.kind,
        pubkey: result.event.pubkey,
        dTag: result.item.dTag,
      }),
      createdAt: nowSec,
    });

    return {
      ok: true,
      item: result.item,
      previousStatus: result.previousStatus,
    };
  }

  removeEvent(
    eventId: string,
    actor: ModerationActor,
    reason: string,
  ): EventTransitionResult | null {
    const normId = eventId.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(normId)) {
      throw new ModerationValidationError('eventId must be a 64-character hex string.');
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new ModerationValidationError('A non-empty removal reason is required.');
    }

    const nowSec = this.nowSeconds();
    const result = this.relay.eventStore.setModerationStatus(normId, 'removed', {
      moderatedBy: actor.actorId,
      reason: trimmedReason,
      nowSec,
    });
    if (!result) return null;

    appendModerationLog(this.db, {
      targetType: 'event',
      targetId: result.event.id,
      action: 'remove',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: trimmedReason,
      previousStatus: result.previousStatus,
      newStatus: 'removed',
      metadata: this.buildActorMeta(actor, {
        kind: result.event.kind,
        pubkey: result.event.pubkey,
        dTag: result.item.dTag,
      }),
      createdAt: nowSec,
    });

    return {
      ok: true,
      item: result.item,
      previousStatus: result.previousStatus,
    };
  }

  restoreEvent(
    eventId: string,
    actor: ModerationActor,
    targetStatus: 'approved' | 'pending' = 'approved',
    reason?: string,
  ): EventTransitionResult | null {
    const normId = eventId.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(normId)) {
      throw new ModerationValidationError('eventId must be a 64-character hex string.');
    }

    if (targetStatus !== 'approved' && targetStatus !== 'pending') {
      throw new ModerationValidationError(
        'targetStatus must be either "approved" or "pending".',
      );
    }

    const nowSec = this.nowSeconds();
    const trimmedReason = (reason ?? '').trim();
    const result = this.relay.eventStore.setModerationStatus(normId, targetStatus, {
      moderatedBy: actor.actorId,
      reason: trimmedReason,
      nowSec,
    });
    if (!result) return null;

    appendModerationLog(this.db, {
      targetType: 'event',
      targetId: result.event.id,
      action: 'restore',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: trimmedReason,
      previousStatus: result.previousStatus,
      newStatus: targetStatus,
      metadata: this.buildActorMeta(actor, {
        kind: result.event.kind,
        pubkey: result.event.pubkey,
        dTag: result.item.dTag,
      }),
      createdAt: nowSec,
    });

    if (targetStatus === 'approved') {
      this.relay.publishApprovedEvent(result.event);
    }

    return {
      ok: true,
      item: result.item,
      previousStatus: result.previousStatus,
    };
  }

  listMerchants(): AdminMerchantSummaryDTO[] {
    const merchantPubkeyRows = this.db
      .prepare('SELECT DISTINCT pubkey FROM events WHERE kind IN (?, ?)')
      .all(NOSTR_KINDS.MERCHANT_STALL, NOSTR_KINDS.LISTING) as unknown as Array<{
      pubkey: string;
    }>;

    if (merchantPubkeyRows.length === 0) {
      return [];
    }

    const blockedMap = new Map<string, BlockedPubkeyDTO>();
    for (const b of this.listBlockedPubkeys()) {
      blockedMap.set(b.pubkey, b);
    }

    const blobCountMap = new Map<string, number>();
    const blobRows = this.db
      .prepare('SELECT pubkey, COUNT(*) AS cnt FROM blossom_blobs GROUP BY pubkey')
      .all() as unknown as Array<{ pubkey: string; cnt: number }>;
    for (const row of blobRows) {
      blobCountMap.set(row.pubkey, Number(row.cnt));
    }

    const reviewCountMap = new Map<string, number>();
    const reviewRows = this.db
      .prepare(
        `SELECT et.tag_value AS merchant_pubkey, COUNT(DISTINCT e.id) AS cnt
         FROM events e
         JOIN event_tags et ON et.event_id = e.id
         WHERE e.kind = ? AND et.tag_name = 'p'
         GROUP BY et.tag_value`,
      )
      .all(NOSTR_KINDS.REVIEW) as unknown as Array<{
      merchant_pubkey: string;
      cnt: number;
    }>;
    for (const row of reviewRows) {
      reviewCountMap.set(row.merchant_pubkey, Number(row.cnt));
    }

    const stmtLatestProfile = this.db.prepare(
      `SELECT id, pubkey, created_at, kind, raw_json, moderation_status
       FROM events
       WHERE pubkey = ? AND kind = ?
       ORDER BY created_at DESC, id ASC
       LIMIT 1`,
    );
    const stmtLatestStall = this.db.prepare(
      `SELECT id, pubkey, created_at, kind, raw_json, moderation_status
       FROM events
       WHERE pubkey = ? AND kind = ?
       ORDER BY created_at DESC, id ASC
       LIMIT 1`,
    );
    const stmtListingCounts = this.db.prepare(
      `SELECT moderation_status, COUNT(*) AS cnt
       FROM events
       WHERE pubkey = ? AND kind = ?
       GROUP BY moderation_status`,
    );
    const stmtLastActive = this.db.prepare(
      `SELECT MAX(created_at) AS max_ts
       FROM events
       WHERE pubkey = ? AND kind != ?`,
    );

    const summaries: AdminMerchantSummaryDTO[] = [];

    for (const { pubkey } of merchantPubkeyRows) {
      let profileName: string | null = null;
      const profileRow = stmtLatestProfile.get(pubkey, NOSTR_KINDS.METADATA) as
        | RawEventRow
        | undefined;
      if (profileRow) {
        try {
          const ev = JSON.parse(profileRow.raw_json) as NostrEvent;
          const meta = JSON.parse(ev.content) as Record<string, unknown>;
          profileName =
            (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
            (typeof meta.name === 'string' && meta.name.trim()) ||
            null;
        } catch {
          profileName = null;
        }
      }

      let stallName: string | null = null;
      let stallStatus: ModerationStatus | null = null;
      let stallEventId: string | null = null;
      const stallRow = stmtLatestStall.get(pubkey, NOSTR_KINDS.MERCHANT_STALL) as
        | RawEventRow
        | undefined;
      if (stallRow) {
        stallEventId = stallRow.id;
        stallStatus = isModerationStatus(stallRow.moderation_status)
          ? stallRow.moderation_status
          : 'approved';
        try {
          const ev = JSON.parse(stallRow.raw_json) as NostrEvent;
          stallName = parseStallEvent(ev)?.name ?? null;
        } catch {
          stallName = null;
        }
      }

      const listingsCount = createEmptyModerationCounts();
      let totalListings = 0;
      const countRows = stmtListingCounts.all(pubkey, NOSTR_KINDS.LISTING) as unknown as Array<{
        moderation_status: string;
        cnt: number;
      }>;
      for (const cr of countRows) {
        const status: ModerationStatus = isModerationStatus(cr.moderation_status)
          ? cr.moderation_status
          : 'approved';
        const cnt = Number(cr.cnt);
        listingsCount[status] += cnt;
        totalListings += cnt;
      }

      const lastRow = stmtLastActive.get(pubkey, NOSTR_KINDS.GIFT_WRAP) as
        | { max_ts: number | null }
        | undefined;
      const lastActiveAt =
        lastRow && lastRow.max_ts !== null ? Number(lastRow.max_ts) : null;

      const blockedInfo = blockedMap.get(pubkey);

      summaries.push({
        pubkey,
        npub: pubkeyToNpub(pubkey),
        stallName,
        stallStatus,
        stallEventId,
        profileName,
        blocked: blockedInfo !== undefined,
        blockedReason: blockedInfo ? blockedInfo.reason : null,
        listingsCount,
        totalListings,
        totalReviews: reviewCountMap.get(pubkey) ?? 0,
        blobCount: blobCountMap.get(pubkey) ?? 0,
        lastActiveAt,
      });
    }

    summaries.sort((a, b) => {
      const tsA = a.lastActiveAt ?? 0;
      const tsB = b.lastActiveAt ?? 0;
      if (tsB !== tsA) return tsB - tsA;
      return a.pubkey < b.pubkey ? -1 : a.pubkey > b.pubkey ? 1 : 0;
    });

    return summaries;
  }

  listBlockedPubkeys(): BlockedPubkeyDTO[] {
    const dbEntries = listBlockedPubkeysInDb(this.db);
    const byPubkey = new Map<string, BlockedPubkeyDTO>();

    for (const entry of dbEntries) {
      byPubkey.set(entry.pubkey, {
        ...entry,
        staticConfig: this.staticBlockedPubkeys.has(entry.pubkey),
      });
    }

    for (const staticPk of this.staticBlockedPubkeys) {
      if (!byPubkey.has(staticPk)) {
        byPubkey.set(staticPk, {
          pubkey: staticPk,
          npub: pubkeyToNpub(staticPk),
          reason: 'Configured via BLOCKED_PUBKEYS environment variable',
          blockedBy: 'env:BLOCKED_PUBKEYS',
          createdAt: 0,
          staticConfig: true,
        });
      }
    }

    return Array.from(byPubkey.values()).sort((a, b) => {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return a.pubkey < b.pubkey ? -1 : a.pubkey > b.pubkey ? 1 : 0;
    });
  }

  banPubkey(
    pubkeyInput: string,
    actor: ModerationActor,
    reason: string,
    removeEvents = true,
  ): BanPubkeyResult {
    const norm = normalizePubkey(pubkeyInput);
    if (!norm) {
      throw new ModerationValidationError(
        'Invalid pubkey (expected 64-char hex or npub1...).',
      );
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new ModerationValidationError('A non-empty ban reason is required.');
    }

    const nowSec = this.nowSeconds();
    const blocked = upsertBlockedPubkey(this.db, {
      pubkey: norm,
      reason: trimmedReason,
      blockedBy: actor.actorId,
      createdAt: nowSec,
    });

    let removedEventsCount = 0;
    if (removeEvents) {
      removedEventsCount = this.relay.eventStore.removeEventsByPubkey(norm, {
        moderatedBy: actor.actorId,
        reason: trimmedReason,
        nowSec,
      });
    }

    appendModerationLog(this.db, {
      targetType: 'pubkey',
      targetId: norm,
      action: 'ban_pubkey',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: trimmedReason,
      metadata: this.buildActorMeta(actor, {
        npub: blocked.npub,
        removeEvents,
        removedEventsCount,
      }),
      createdAt: nowSec,
    });

    return {
      ok: true,
      blocked: {
        ...blocked,
        staticConfig: this.staticBlockedPubkeys.has(norm),
      },
      removedEventsCount,
    };
  }

  unbanPubkey(
    pubkeyInput: string,
    actor: ModerationActor,
    reason?: string,
  ): UnbanPubkeyResult {
    const norm = normalizePubkey(pubkeyInput);
    if (!norm) {
      throw new ModerationValidationError(
        'Invalid pubkey (expected 64-char hex or npub1...).',
      );
    }

    const unblocked = removeBlockedPubkey(this.db, norm);
    const trimmedReason = (reason ?? '').trim();

    if (unblocked) {
      appendModerationLog(this.db, {
        targetType: 'pubkey',
        targetId: norm,
        action: 'unban_pubkey',
        actorType: actor.actorType,
        actorId: actor.actorId,
        reason: trimmedReason,
        metadata: this.buildActorMeta(actor, {
          npub: pubkeyToNpub(norm),
          staticConfig: this.staticBlockedPubkeys.has(norm),
        }),
        createdAt: this.nowSeconds(),
      });
    }

    return {
      ok: true,
      unblocked,
      staticConfig: this.staticBlockedPubkeys.has(norm),
    };
  }

  listBlobs(options?: ListAllBlobsOptions): BlossomBlobAdminDTO[] {
    return this.blossom.listAllBlobs(options);
  }

  async deleteBlob(
    sha256: string,
    actor: ModerationActor,
    reason?: string,
  ): Promise<DeleteBlobResult> {
    const norm = sha256.trim().toLowerCase();
    if (!LOWER_HEX_64_RE.test(norm)) {
      throw new ModerationValidationError('sha256 must be a 64-character hex string.');
    }

    const deleted = await this.blossom.adminDeleteBlob(norm);
    const trimmedReason = (reason ?? '').trim();

    if (deleted) {
      appendModerationLog(this.db, {
        targetType: 'blob',
        targetId: norm,
        action: 'delete_blob',
        actorType: actor.actorType,
        actorId: actor.actorId,
        reason: trimmedReason,
        metadata: this.buildActorMeta(actor),
        createdAt: this.nowSeconds(),
      });
    }

    return { ok: true, deleted };
  }

  getAuditLog(options?: ListModerationLogOptions): ModerationAuditEntryDTO[] {
    return listModerationLog(this.db, options);
  }

  getMySubmissions(pubkey: string): MerchantSubmissionDTO[] {
    return this.relay.eventStore.getAuthorSubmissions(pubkey, [
      NOSTR_KINDS.LISTING,
      NOSTR_KINDS.MERCHANT_STALL,
    ]);
  }

  listApiKeys(): ApiKeyRecordDTO[] {
    return this.apiKeys.listApiKeys();
  }

  createApiKey(input: CreateApiKeyInput, actor: ModerationActor): CreatedApiKeyDTO {
    let created: CreatedApiKeyDTO;
    try {
      created = this.apiKeys.createApiKey(input);
    } catch (err) {
      throw new ModerationValidationError(
        err instanceof Error ? err.message : 'Invalid API key creation payload.',
      );
    }

    appendModerationLog(this.db, {
      targetType: 'api_key',
      targetId: created.id,
      action: 'create_api_key',
      actorType: actor.actorType,
      actorId: actor.actorId,
      reason: `Created scoped API key "${created.name}"`,
      metadata: this.buildActorMeta(actor, {
        name: created.name,
        keyPrefix: created.keyPrefix,
        scopes: created.scopes,
      }),
      createdAt: this.nowSeconds(),
    });

    return created;
  }

  revokeApiKey(id: string, actor: ModerationActor): { ok: true; revoked: boolean } {
    const existing = this.apiKeys.getApiKeyById(id);
    const revoked = this.apiKeys.revokeApiKey(id);

    if (revoked) {
      appendModerationLog(this.db, {
        targetType: 'api_key',
        targetId: id.trim(),
        action: 'revoke_api_key',
        actorType: actor.actorType,
        actorId: actor.actorId,
        reason: existing
          ? `Revoked API key "${existing.name}" (${existing.keyPrefix})`
          : 'Revoked API key',
        metadata: this.buildActorMeta(actor, {
          ...(existing ? { name: existing.name, keyPrefix: existing.keyPrefix } : {}),
        }),
        createdAt: this.nowSeconds(),
      });
    }

    return { ok: true, revoked };
  }
}
