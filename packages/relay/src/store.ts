import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import {
  NOSTR_KINDS,
  createEmptyModerationCounts,
  isAddressableKind,
  isModerationStatus,
  isReplaceableKind,
  normalizePubkey,
  parseModerationEventPayload,
  type MerchantSubmissionDTO,
  type ModerationPolicy,
  type ModerationQueueItemDTO,
  type ModerationStatus,
  type ModerationStatusCounts,
  type NostrEvent,
  type NostrFilter,
} from '@scruple-marketplace/shared';
import {
  buildFts5Query,
  deleteEventFromSearch,
  getModerationPolicy,
  indexEventForSearch,
  isPubkeyBlockedInDb,
  searchEventsFts,
} from '@scruple-marketplace/shared/db';
import {
  compileFilterToSql,
  type FilterVisibilityOptions,
} from './filters.js';
import { DEFAULT_RELAY_LIMITS } from './nip11.js';

export { isAddressableKind, isReplaceableKind } from '@scruple-marketplace/shared';

const SINGLE_LETTER_RE = /^[a-zA-Z]$/;
const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;
const INDEXED_MULTI_LETTER_TAGS = new Set<string>(['category', 'type', 'status', 'rail']);

/**
 * Tags permitted to differ when a merchant takes down (`paused`) or marks sold (`sold`)
 * an already-approved `kind: 30402` listing without requiring admin re-approval.
 * Every substantive tag (`title`, `summary`, `price_grains`, `price`, `image`, `rail`,
 * `shipping`, `deliverable`, `xsl_address`, `ecash_mint`, `category`, `type`, `spec`,
 * `requirements`, `location`, `condition`, `turnaround`, `t`, `stall`, etc.) and `content`
 * MUST remain strictly identical.
 */
const NON_SUBSTANTIVE_LISTING_TAGS = new Set<string>([
  'status',
  'published_at',
  'client',
  '-',
  'stock',
]);

export function isEphemeralKind(kind: number): boolean {
  return kind >= 20000 && kind < 30000;
}

export function extractDTag(event: Pick<NostrEvent, 'tags'>): string {
  const found = event.tags.find((t) => t.length >= 1 && t[0] === 'd');
  return found && typeof found[1] === 'string' ? found[1] : '';
}

function canonicalSubstantiveListingTags(tags: readonly string[][]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length === 0) continue;
    if (NON_SUBSTANTIVE_LISTING_TAGS.has(tag[0])) continue;
    out.push(JSON.stringify(tag));
  }
  out.sort();
  return out;
}

/**
 * Returns `true` ONLY when `incomingEvent` is a `kind: 30402` listing update whose sole
 * substantive change relative to `existingEvent` is setting `status` to `'paused'` or `'sold'`,
 * keeping `content` and every substantive listing tag identical.
 */
export function isSafeListingStatusDowngrade(
  existingEvent: NostrEvent,
  incomingEvent: NostrEvent,
): boolean {
  if (
    existingEvent.kind !== NOSTR_KINDS.LISTING ||
    incomingEvent.kind !== NOSTR_KINDS.LISTING
  ) {
    return false;
  }

  const statusTags = incomingEvent.tags.filter(
    (t) => Array.isArray(t) && t.length >= 2 && t[0] === 'status',
  );
  if (statusTags.length !== 1) return false;
  const incomingStatus = statusTags[0][1];
  if (incomingStatus !== 'paused' && incomingStatus !== 'sold') {
    return false;
  }

  if (existingEvent.content !== incomingEvent.content) {
    return false;
  }

  const prevTags = canonicalSubstantiveListingTags(existingEvent.tags);
  const nextTags = canonicalSubstantiveListingTags(incomingEvent.tags);
  if (prevTags.length !== nextTags.length) {
    return false;
  }
  for (let i = 0; i < prevTags.length; i += 1) {
    if (prevTags[i] !== nextTags[i]) {
      return false;
    }
  }
  return true;
}

export interface SQLiteEventStoreOptions {
  defaultModerationPolicy?: Partial<ModerationPolicy>;
}

export interface SaveEventOptions {
  /** Override initial moderation status (intended for trusted seeders/internal tooling). */
  initialModerationStatus?: ModerationStatus;
  moderatedBy?: string | null;
  moderatedAt?: number | null;
  moderationReason?: string;
}

export type StoreEventResult =
  | {
      status: 'stored';
      event: NostrEvent;
      deletedIds: string[];
      moderationStatus: ModerationStatus;
    }
  | { status: 'ephemeral'; event: NostrEvent }
  | { status: 'duplicate'; event: NostrEvent; moderationStatus?: ModerationStatus }
  | { status: 'deleted_tombstone'; reason: string }
  | { status: 'superseded'; reason: string };

export interface SetModerationStatusOptions {
  moderatedBy: string;
  reason?: string;
  nowSec?: number;
}

export interface SetModerationStatusResult {
  event: NostrEvent;
  previousStatus: ModerationStatus;
  newStatus: ModerationStatus;
  item: ModerationQueueItemDTO;
}

export interface ModerationQueueFilter {
  status?: ModerationStatus | 'all';
  kinds?: readonly number[];
  pubkey?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface ModerationQueueResult {
  items: ModerationQueueItemDTO[];
  total: number;
}

export interface ModerationStatusBreakdown {
  all: ModerationStatusCounts;
  listings: ModerationStatusCounts;
  stalls: ModerationStatusCounts;
  reviews: ModerationStatusCounts;
  totalPublicEvents: number;
  activeApprovedListings: number;
  merchantCount: number;
}

interface EventIdCreatedRow {
  id: string;
  created_at: number;
}

interface AddressableExistingRow {
  id: string;
  created_at: number;
  raw_json: string;
  moderation_status: string;
  moderated_by: string | null;
  moderated_at: number | null;
  moderation_reason: string;
}

interface TargetEventRow {
  id: string;
  pubkey: string;
  kind: number;
}

interface RawEventRow {
  id: string;
  kind: number;
  created_at: number;
  raw_json: string;
}

interface ModerationEventRow {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  d_tag: string | null;
  raw_json: string;
  moderation_status: string;
  moderated_by: string | null;
  moderated_at: number | null;
  moderation_reason: string;
}

export interface RawStoredEvent {
  id: string;
  kind: number;
  created_at: number;
  raw_json: string;
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function rowToModerationQueueItem(row: ModerationEventRow): ModerationQueueItemDTO {
  const event = JSON.parse(row.raw_json) as NostrEvent;
  const moderationStatus: ModerationStatus = isModerationStatus(row.moderation_status)
    ? row.moderation_status
    : 'approved';
  return {
    eventId: row.id,
    kind: Number(row.kind),
    pubkey: row.pubkey,
    dTag: row.d_tag,
    createdAt: Number(row.created_at),
    moderationStatus,
    moderatedBy: row.moderated_by ?? null,
    moderatedAt: row.moderated_at !== null ? Number(row.moderated_at) : null,
    moderationReason: row.moderation_reason ?? '',
    event,
    ...parseModerationEventPayload(event),
  };
}

function rowToMerchantSubmission(row: ModerationEventRow): MerchantSubmissionDTO {
  const event = JSON.parse(row.raw_json) as NostrEvent;
  const moderationStatus: ModerationStatus = isModerationStatus(row.moderation_status)
    ? row.moderation_status
    : 'approved';
  const payload = parseModerationEventPayload(event);
  return {
    eventId: row.id,
    kind: Number(row.kind),
    dTag: row.d_tag,
    createdAt: Number(row.created_at),
    moderationStatus,
    moderatedAt: row.moderated_at !== null ? Number(row.moderated_at) : null,
    moderationReason: row.moderation_reason ?? '',
    event,
    ...(payload.parsedListing !== undefined ? { parsedListing: payload.parsedListing } : {}),
    ...(payload.parsedStall !== undefined ? { parsedStall: payload.parsedStall } : {}),
  };
}

/**
 * Determine if `incoming` strictly beats `existing` per NIP-01 replaceable rules:
 * higher `created_at` wins; on exact tie, lexicographically smaller `id` wins.
 */
function incomingWinsTieBreak(
  incoming: Pick<NostrEvent, 'id' | 'created_at'>,
  existing: { id: string; created_at: number },
): boolean {
  if (incoming.created_at > existing.created_at) return true;
  if (incoming.created_at < existing.created_at) return false;
  return incoming.id < existing.id;
}

/**
 * SQLite-backed Nostr event store (`node:sqlite` `DatabaseSync`) handling:
 * - Strict pre-moderation status assignment (zero auto-posting for listings by default)
 * - Idempotent event inserts and `event_tags` indexing (`COLLATE BINARY`)
 * - Replaceable (`0`, `3`, `10000–19999`) & addressable (`30000–39999`) replacement
 * - Ephemeral (`20000–29999`) pass-through without persistence
 * - NIP-09 (`kind: 5`) deletion (`e` and `a` tags) with author verification & tombstones
 * - NIP-50 SQLite FTS5 indexing (`events_fts`) strictly for `approved` public searchable kinds (NEVER `kind: 1059` or unapproved events)
 * - Indexed NIP-01 + NIP-50 filter queries with strict gift-wrap and moderation visibility isolation
 * - Admin moderation queue, approval/rejection/removal controls, and author submission tracking
 */
export class SQLiteEventStore {
  private readonly db: DatabaseSync;
  private readonly defaultModerationPolicy?: Partial<ModerationPolicy>;
  private readonly stmtHasEvent: StatementSync;
  private readonly stmtGetRawById: StatementSync;
  private readonly stmtGetWithModerationById: StatementSync;
  private readonly stmtGetTargetById: StatementSync;
  private readonly stmtIsDeletedForAuthor: StatementSync;
  private readonly stmtIsDeletedAny: StatementSync;
  private readonly stmtSelectReplaceable: StatementSync;
  private readonly stmtDeleteReplaceable: StatementSync;
  private readonly stmtSelectAddressable: StatementSync;
  private readonly stmtDeleteAddressable: StatementSync;
  private readonly stmtSelectAddressableBefore: StatementSync;
  private readonly stmtInsertEvent: StatementSync;
  private readonly stmtInsertTag: StatementSync;
  private readonly stmtDeleteEventById: StatementSync;
  private readonly stmtInsertTombstone: StatementSync;
  private readonly stmtUpdateModerationStatus: StatementSync;
  private readonly stmtSelectPublicIdsByPubkey: StatementSync;
  private readonly stmtRemovePublicEventsByPubkey: StatementSync;
  private readonly stmtCountEvents: StatementSync;
  private readonly stmtCountActiveListings: StatementSync;
  private readonly stmtCountByModeration: StatementSync;
  private readonly stmtCountMerchants: StatementSync;

  constructor(db: DatabaseSync, options?: SQLiteEventStoreOptions) {
    this.db = db;
    this.defaultModerationPolicy = options?.defaultModerationPolicy;

    this.stmtHasEvent = db.prepare(
      'SELECT moderation_status FROM events WHERE id = ? LIMIT 1',
    );
    this.stmtGetRawById = db.prepare('SELECT raw_json FROM events WHERE id = ? LIMIT 1');
    this.stmtGetWithModerationById = db.prepare(
      `SELECT id, pubkey, created_at, kind, d_tag, raw_json, moderation_status, moderated_by, moderated_at, moderation_reason
       FROM events
       WHERE id = ? AND kind != ?
       LIMIT 1`,
    );
    this.stmtGetTargetById = db.prepare(
      'SELECT id, pubkey, kind FROM events WHERE id = ? LIMIT 1',
    );
    this.stmtIsDeletedForAuthor = db.prepare(
      'SELECT 1 AS found FROM deleted_events WHERE target_id = ? AND author_pubkey = ? LIMIT 1',
    );
    this.stmtIsDeletedAny = db.prepare(
      'SELECT 1 AS found FROM deleted_events WHERE target_id = ? LIMIT 1',
    );
    this.stmtSelectReplaceable = db.prepare(
      'SELECT id, created_at FROM events WHERE pubkey = ? AND kind = ?',
    );
    this.stmtDeleteReplaceable = db.prepare(
      'DELETE FROM events WHERE pubkey = ? AND kind = ?',
    );
    this.stmtSelectAddressable = db.prepare(
      `SELECT id, created_at, raw_json, moderation_status, moderated_by, moderated_at, moderation_reason
       FROM events
       WHERE pubkey = ? AND kind = ? AND d_tag = ?`,
    );
    this.stmtDeleteAddressable = db.prepare(
      'DELETE FROM events WHERE pubkey = ? AND kind = ? AND d_tag = ?',
    );
    this.stmtSelectAddressableBefore = db.prepare(
      'SELECT id FROM events WHERE pubkey = ? AND kind = ? AND d_tag = ? AND created_at <= ?',
    );
    this.stmtInsertEvent = db.prepare(
      `INSERT INTO events
         (id, pubkey, created_at, kind, d_tag, tags_json, content, sig, raw_json, moderation_status, moderated_by, moderated_at, moderation_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stmtInsertTag = db.prepare(
      'INSERT INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)',
    );
    this.stmtDeleteEventById = db.prepare('DELETE FROM events WHERE id = ?');
    this.stmtInsertTombstone = db.prepare(
      `INSERT OR IGNORE INTO deleted_events (target_id, author_pubkey, deletion_id, deleted_at)
       VALUES (?, ?, ?, ?)`,
    );
    this.stmtUpdateModerationStatus = db.prepare(
      `UPDATE events
       SET moderation_status = ?, moderated_by = ?, moderated_at = ?, moderation_reason = ?
       WHERE id = ? AND kind != ?`,
    );
    this.stmtSelectPublicIdsByPubkey = db.prepare(
      `SELECT id FROM events
       WHERE pubkey = ? AND kind != ? AND moderation_status != 'removed'`,
    );
    this.stmtRemovePublicEventsByPubkey = db.prepare(
      `UPDATE events
       SET moderation_status = 'removed', moderated_by = ?, moderated_at = ?, moderation_reason = ?
       WHERE pubkey = ? AND kind != ? AND moderation_status != 'removed'`,
    );
    this.stmtCountEvents = db.prepare('SELECT COUNT(*) AS cnt FROM events');
    this.stmtCountActiveListings = db.prepare(
      `SELECT COUNT(*) AS cnt FROM events e
       WHERE e.kind = ?
         AND e.moderation_status = 'approved'
         AND NOT EXISTS (
           SELECT 1 FROM json_each(e.tags_json) AS jt
           WHERE json_extract(jt.value, '$[0]') = 'status'
             AND json_extract(jt.value, '$[1]') IN ('paused', 'sold')
         )`,
    );
    this.stmtCountByModeration = db.prepare(
      `SELECT kind, moderation_status, COUNT(*) AS cnt
       FROM events
       WHERE kind != ?
       GROUP BY kind, moderation_status`,
    );
    this.stmtCountMerchants = db.prepare(
      'SELECT COUNT(DISTINCT pubkey) AS cnt FROM events WHERE kind IN (?, ?)',
    );
  }

  /** Return the currently active moderation policy (SQLite override or store default). */
  getModerationPolicy(): ModerationPolicy {
    return getModerationPolicy(this.db, this.defaultModerationPolicy);
  }

  /** Live-check whether `pubkey` is present in SQLite `blocked_pubkeys`. */
  isPubkeyBlocked(pubkey: string): boolean {
    return isPubkeyBlockedInDb(this.db, pubkey);
  }

  saveEvent(event: NostrEvent, options?: SaveEventOptions): StoreEventResult {
    if (isEphemeralKind(event.kind)) {
      return { status: 'ephemeral', event };
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      // 1. Block re-insertion of previously deleted events (NIP-09 tombstone)
      if (this.stmtIsDeletedForAuthor.get(event.id, event.pubkey) !== undefined) {
        this.db.exec('ROLLBACK');
        return {
          status: 'deleted_tombstone',
          reason: 'blocked: event was previously deleted by author',
        };
      }

      // 2. Idempotent duplicate check
      const existingDup = this.stmtHasEvent.get(event.id) as
        | { moderation_status: string }
        | undefined;
      if (existingDup !== undefined) {
        this.db.exec('ROLLBACK');
        return {
          status: 'duplicate',
          event,
          moderationStatus: isModerationStatus(existingDup.moderation_status)
            ? existingDup.moderation_status
            : 'approved',
        };
      }

      // 3. Replaceable events (0, 3, 10000-19999)
      if (isReplaceableKind(event.kind)) {
        const existingRows = this.stmtSelectReplaceable.all(
          event.pubkey,
          event.kind,
        ) as unknown as EventIdCreatedRow[];
        for (const existing of existingRows) {
          if (
            !incomingWinsTieBreak(event, {
              id: existing.id,
              created_at: Number(existing.created_at),
            })
          ) {
            this.db.exec('ROLLBACK');
            return {
              status: 'superseded',
              reason: 'invalid: superseded by newer replaceable event',
            };
          }
        }
        if (existingRows.length > 0) {
          for (const existing of existingRows) {
            deleteEventFromSearch(this.db, existing.id);
          }
          this.stmtDeleteReplaceable.run(event.pubkey, event.kind);
        }
      }

      // 4. Addressable / Parameterized Replaceable events (30000-39999)
      let dTag: string | null = null;
      let previousAddressableRows: AddressableExistingRow[] = [];
      if (isAddressableKind(event.kind)) {
        dTag = extractDTag(event);
        previousAddressableRows = this.stmtSelectAddressable.all(
          event.pubkey,
          event.kind,
          dTag,
        ) as unknown as AddressableExistingRow[];
        for (const existing of previousAddressableRows) {
          if (
            !incomingWinsTieBreak(event, {
              id: existing.id,
              created_at: Number(existing.created_at),
            })
          ) {
            this.db.exec('ROLLBACK');
            return {
              status: 'superseded',
              reason: 'invalid: superseded by newer addressable event',
            };
          }
        }
        if (previousAddressableRows.length > 0) {
          for (const existing of previousAddressableRows) {
            deleteEventFromSearch(this.db, existing.id);
          }
          this.stmtDeleteAddressable.run(event.pubkey, event.kind, dTag);
        }
      }

      // 5. Determine initial moderation_status (STRICT pre-moderation for listings by default)
      let moderationStatus: ModerationStatus;
      let moderatedBy: string | null = options?.moderatedBy ?? null;
      let moderatedAt: number | null = options?.moderatedAt ?? null;
      let moderationReason = (options?.moderationReason ?? '').trim();

      if (options?.initialModerationStatus !== undefined) {
        moderationStatus = options.initialModerationStatus;
      } else {
        const policy = getModerationPolicy(this.db, this.defaultModerationPolicy);
        if (event.kind === NOSTR_KINDS.LISTING) {
          if (policy.listingsRequireApproval) {
            const approvedPrev = previousAddressableRows.find(
              (row) => row.moderation_status === 'approved',
            );
            if (approvedPrev) {
              const prevEvent = JSON.parse(approvedPrev.raw_json) as NostrEvent;
              if (isSafeListingStatusDowngrade(prevEvent, event)) {
                moderationStatus = 'approved';
                moderatedBy = approvedPrev.moderated_by ?? null;
                moderatedAt =
                  approvedPrev.moderated_at !== null
                    ? Number(approvedPrev.moderated_at)
                    : null;
                moderationReason = approvedPrev.moderation_reason ?? '';
              } else {
                moderationStatus = 'pending';
              }
            } else {
              moderationStatus = 'pending';
            }
          } else {
            moderationStatus = 'approved';
          }
        } else if (event.kind === NOSTR_KINDS.MERCHANT_STALL) {
          moderationStatus = policy.stallsRequireApproval ? 'pending' : 'approved';
        } else if (
          event.kind === NOSTR_KINDS.REVIEW ||
          event.kind === NOSTR_KINDS.REVIEW_REPLY
        ) {
          moderationStatus = policy.reviewsRequireApproval ? 'pending' : 'approved';
        } else {
          // kind 0 (metadata), 5 (deletion), 1059 (gift wrap), 30403 (receipt)
          moderationStatus = 'approved';
        }
      }

      // 6. Persist event + tags
      const rawJson = JSON.stringify(event);
      const tagsJson = JSON.stringify(event.tags);
      this.stmtInsertEvent.run(
        event.id,
        event.pubkey,
        event.created_at,
        event.kind,
        dTag,
        tagsJson,
        event.content,
        event.sig,
        rawJson,
        moderationStatus,
        moderatedBy,
        moderatedAt,
        moderationReason,
      );

      const seenTags = new Set<string>();
      for (const tag of event.tags) {
        if (
          tag.length >= 2 &&
          typeof tag[1] === 'string' &&
          (SINGLE_LETTER_RE.test(tag[0]) || INDEXED_MULTI_LETTER_TAGS.has(tag[0]))
        ) {
          const dedupKey = `${tag[0]}\u0000${tag[1]}`;
          if (!seenTags.has(dedupKey)) {
            seenTags.add(dedupKey);
            this.stmtInsertTag.run(event.id, tag[0], tag[1]);
          }
        }
      }

      // 7. Index ONLY approved public searchable events into SQLite FTS5 (NEVER kind: 1059 or pending/rejected/removed)
      if (moderationStatus === 'approved' && event.kind !== NOSTR_KINDS.GIFT_WRAP) {
        indexEventForSearch(this.db, event);
      } else {
        deleteEventFromSearch(this.db, event.id);
      }

      // 8. NIP-09 Deletion processing (kind: 5, supporting `e` and `a` tags)
      const deletedIds: string[] = [];
      if (event.kind === NOSTR_KINDS.DELETION) {
        for (const tag of event.tags) {
          if (tag.length < 2) continue;

          if (tag[0] === 'e' && LOWER_HEX_64_RE.test(tag[1])) {
            const targetId = tag[1];
            const target = this.stmtGetTargetById.get(targetId) as TargetEventRow | undefined;
            if (
              target &&
              target.pubkey === event.pubkey &&
              Number(target.kind) !== NOSTR_KINDS.DELETION
            ) {
              this.stmtDeleteEventById.run(targetId);
              deleteEventFromSearch(this.db, targetId);
              this.stmtInsertTombstone.run(targetId, event.pubkey, event.id, event.created_at);
              deletedIds.push(targetId);
            }
          } else if (tag[0] === 'a' && typeof tag[1] === 'string') {
            const parts = tag[1].split(':');
            if (parts.length >= 3) {
              const targetKind = Number.parseInt(parts[0], 10);
              const targetPubkey = parts[1].toLowerCase();
              const targetD = parts.slice(2).join(':');
              if (
                Number.isSafeInteger(targetKind) &&
                targetKind !== NOSTR_KINDS.DELETION &&
                targetPubkey === event.pubkey
              ) {
                const matched = this.stmtSelectAddressableBefore.all(
                  targetPubkey,
                  targetKind,
                  targetD,
                  event.created_at,
                ) as unknown as Array<{ id: string }>;
                for (const row of matched) {
                  this.stmtDeleteEventById.run(row.id);
                  deleteEventFromSearch(this.db, row.id);
                  this.stmtInsertTombstone.run(row.id, event.pubkey, event.id, event.created_at);
                  deletedIds.push(row.id);
                }
              }
            }
          }
        }
      }

      this.db.exec('COMMIT');
      return { status: 'stored', event, deletedIds, moderationStatus };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Execute NIP-01 + NIP-50 filters (logical OR across filters), deduplicate by event `id`,
   * enforce gift-wrap & moderation visibility (`moderation_status = 'approved'` unless
   * `visibility.includeUnapproved === true`), and return raw stored rows.
   */
  queryRawEvents(
    filters: readonly NostrFilter[],
    maxLimit = DEFAULT_RELAY_LIMITS.max_limit,
    visibility?: FilterVisibilityOptions,
  ): RawStoredEvent[] {
    const byId = new Map<string, RawStoredEvent>();
    const bm25Order = new Map<string, number>();
    const allFiltersHaveSearch =
      filters.length > 0 &&
      filters.every((f) => typeof f.search === 'string' && f.search.trim().length > 0);

    for (const filter of filters) {
      const effectiveLimit =
        filter.limit !== undefined ? Math.min(filter.limit, maxLimit) : maxLimit;
      if (effectiveLimit <= 0) continue;

      if (filter.search && filter.search.trim().length > 0) {
        // NIP-50 full-text search via SQLite FTS5 (`buildFts5Query` + `searchEventsFts`)
        if (!buildFts5Query(filter.search)) {
          continue;
        }
        const ftsIds = searchEventsFts(this.db, filter.search, {
          kinds: filter.kinds,
          limit: 1000,
        });
        if (ftsIds.length === 0) continue;

        let candidateIds = ftsIds;
        if (filter.ids !== undefined) {
          const requestedIds = new Set(filter.ids);
          candidateIds = ftsIds.filter((id) => requestedIds.has(id));
          if (candidateIds.length === 0) continue;
        }

        const rankIndex = new Map<string, number>();
        candidateIds.forEach((id, idx) => rankIndex.set(id, idx));

        const sqlFilter: NostrFilter = {
          ...filter,
          ids: candidateIds,
          limit: Math.max(effectiveLimit, candidateIds.length),
        };
        delete sqlFilter.search;

        const compiled = compileFilterToSql(sqlFilter, Math.max(maxLimit, 1000), {
          ...visibility,
          excludeGiftWraps: true, // kind: 1059 is never searchable
        });
        if (!compiled) continue;

        const stmt = this.db.prepare(compiled.sql);
        const rows = stmt.all(...compiled.params) as unknown as RawEventRow[];

        // Rank by BM25 relevance (tie-breaking by created_at DESC, id ASC), then apply filter.limit
        rows.sort((a, b) => {
          const rankA = rankIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER;
          const rankB = rankIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER;
          if (rankA !== rankB) return rankA - rankB;
          if (b.created_at !== a.created_at) return b.created_at - a.created_at;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        for (const row of rows.slice(0, effectiveLimit)) {
          const rank = rankIndex.get(row.id) ?? Number.MAX_SAFE_INTEGER;
          const prevRank = bm25Order.get(row.id);
          if (prevRank === undefined || rank < prevRank) {
            bm25Order.set(row.id, rank);
          }
          if (!byId.has(row.id)) {
            byId.set(row.id, {
              id: row.id,
              kind: Number(row.kind),
              created_at: Number(row.created_at),
              raw_json: row.raw_json,
            });
          }
        }
        continue;
      }

      const compiled = compileFilterToSql(filter, maxLimit, visibility);
      if (!compiled) continue;

      const stmt = this.db.prepare(compiled.sql);
      const rows = stmt.all(...compiled.params) as unknown as RawEventRow[];
      for (const row of rows) {
        if (!byId.has(row.id)) {
          byId.set(row.id, {
            id: row.id,
            kind: Number(row.kind),
            created_at: Number(row.created_at),
            raw_json: row.raw_json,
          });
        }
      }
    }

    const events = Array.from(byId.values());
    if (allFiltersHaveSearch) {
      events.sort((a, b) => {
        const rankA = bm25Order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rankB = bm25Order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;
        if (b.created_at !== a.created_at) return b.created_at - a.created_at;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    } else {
      events.sort((a, b) => {
        if (b.created_at !== a.created_at) {
          return b.created_at - a.created_at;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    }
    return events;
  }

  /**
   * Execute NIP-01 + NIP-50 filters (logical OR across filters), deduplicate by event `id`,
   * and return parsed Nostr events.
   */
  queryEvents(
    filters: readonly NostrFilter[],
    maxLimit = DEFAULT_RELAY_LIMITS.max_limit,
    visibility?: FilterVisibilityOptions,
  ): NostrEvent[] {
    return this.queryRawEvents(filters, maxLimit, visibility).map(
      (row) => JSON.parse(row.raw_json) as NostrEvent,
    );
  }

  getEventById(id: string): NostrEvent | null {
    const row = this.stmtGetRawById.get(id) as { raw_json: string } | undefined;
    return row ? (JSON.parse(row.raw_json) as NostrEvent) : null;
  }

  /** Fetch a public event together with its moderation metadata (excludes `kind: 1059`). */
  getEventWithModeration(eventId: string): ModerationQueueItemDTO | null {
    const row = this.stmtGetWithModerationById.get(
      eventId.trim().toLowerCase(),
      NOSTR_KINDS.GIFT_WRAP,
    ) as ModerationEventRow | undefined;
    return row ? rowToModerationQueueItem(row) : null;
  }

  /**
   * Atomically update an event's moderation status and synchronize `events_fts`:
   * - `'approved'` indexes the public searchable event into `events_fts`.
   * - `'pending' | 'rejected' | 'removed'` removes the event from `events_fts`.
   * Strictly ignores `kind: 1059` gift wraps.
   */
  setModerationStatus(
    eventId: string,
    status: ModerationStatus,
    options: SetModerationStatusOptions,
  ): SetModerationStatusResult | null {
    const normId = eventId.trim().toLowerCase();
    const moderatedAt = options.nowSec ?? Math.floor(Date.now() / 1000);
    const reason = (options.reason ?? '').trim();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.stmtGetWithModerationById.get(
        normId,
        NOSTR_KINDS.GIFT_WRAP,
      ) as ModerationEventRow | undefined;
      if (!existing) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const previousStatus: ModerationStatus = isModerationStatus(existing.moderation_status)
        ? existing.moderation_status
        : 'approved';
      const event = JSON.parse(existing.raw_json) as NostrEvent;

      this.stmtUpdateModerationStatus.run(
        status,
        options.moderatedBy,
        moderatedAt,
        reason,
        normId,
        NOSTR_KINDS.GIFT_WRAP,
      );

      if (status === 'approved') {
        indexEventForSearch(this.db, event);
      } else {
        deleteEventFromSearch(this.db, event.id);
      }

      const updatedRow: ModerationEventRow = {
        ...existing,
        moderation_status: status,
        moderated_by: options.moderatedBy,
        moderated_at: moderatedAt,
        moderation_reason: reason,
      };

      this.db.exec('COMMIT');
      return {
        event,
        previousStatus,
        newStatus: status,
        item: rowToModerationQueueItem(updatedRow),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Atomically mark all public events authored by `pubkey` as `'removed'` and purge them
   * from `events_fts` (strictly preserving `kind: 1059` private gift wraps untouched).
   * Returns the number of events transitioned to `'removed'`.
   */
  removeEventsByPubkey(pubkey: string, options: SetModerationStatusOptions): number {
    const normPk = normalizePubkey(pubkey);
    if (!normPk) return 0;

    const moderatedAt = options.nowSec ?? Math.floor(Date.now() / 1000);
    const reason = (options.reason ?? '').trim();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const targets = this.stmtSelectPublicIdsByPubkey.all(
        normPk,
        NOSTR_KINDS.GIFT_WRAP,
      ) as unknown as Array<{ id: string }>;

      if (targets.length === 0) {
        this.db.exec('COMMIT');
        return 0;
      }

      for (const row of targets) {
        deleteEventFromSearch(this.db, row.id);
      }

      const result = this.stmtRemovePublicEventsByPubkey.run(
        options.moderatedBy,
        moderatedAt,
        reason,
        normPk,
        NOSTR_KINDS.GIFT_WRAP,
      );

      this.db.exec('COMMIT');
      return Number(result.changes);
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Query the admin moderation queue with status, kind, author, text search, and pagination.
   * STRICTLY excludes `kind: 1059` gift wraps even if explicitly requested.
   */
  listModerationQueue(filter: ModerationQueueFilter = {}): ModerationQueueResult {
    const conditions: string[] = ['e.kind != ?'];
    const params: SQLInputValue[] = [NOSTR_KINDS.GIFT_WRAP];

    if (filter.status && filter.status !== 'all') {
      if (!isModerationStatus(filter.status)) {
        return { items: [], total: 0 };
      }
      conditions.push('e.moderation_status = ?');
      params.push(filter.status);
    }

    if (filter.kinds !== undefined) {
      const allowedKinds = filter.kinds.filter(
        (k) => Number.isSafeInteger(k) && k !== NOSTR_KINDS.GIFT_WRAP,
      );
      if (allowedKinds.length === 0) {
        return { items: [], total: 0 };
      }
      const placeholders = allowedKinds.map(() => '?').join(', ');
      conditions.push(`e.kind IN (${placeholders})`);
      params.push(...allowedKinds);
    }

    if (filter.pubkey !== undefined && filter.pubkey.trim().length > 0) {
      const normPk = normalizePubkey(filter.pubkey);
      if (!normPk) {
        return { items: [], total: 0 };
      }
      conditions.push('e.pubkey = ?');
      params.push(normPk);
    }

    if (filter.search !== undefined && filter.search.trim().length > 0) {
      const tokens = filter.search
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 8);
      for (const token of tokens) {
        const pattern = `%${escapeLikePattern(token)}%`;
        conditions.push(
          "(LOWER(e.id) LIKE ? ESCAPE '\\' OR LOWER(e.pubkey) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(e.d_tag, '')) LIKE ? ESCAPE '\\' OR LOWER(e.tags_json) LIKE ? ESCAPE '\\' OR LOWER(e.content) LIKE ? ESCAPE '\\' OR LOWER(e.moderation_reason) LIKE ? ESCAPE '\\')",
        );
        params.push(pattern, pattern, pattern, pattern, pattern, pattern);
      }
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM events e ${whereClause}`)
      .get(...params) as { cnt: number } | undefined;
    const total = countRow ? Number(countRow.cnt) : 0;

    const limit = Math.max(1, Math.min(Math.trunc(filter.limit ?? 50), 200));
    const offset = Math.max(0, Math.trunc(filter.offset ?? 0));

    const rows = this.db
      .prepare(
        `SELECT e.id, e.pubkey, e.created_at, e.kind, e.d_tag, e.raw_json, e.moderation_status, e.moderated_by, e.moderated_at, e.moderation_reason
         FROM events e
         ${whereClause}
         ORDER BY e.created_at DESC, e.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as ModerationEventRow[];

    return {
      items: rows.map(rowToModerationQueueItem),
      total,
    };
  }

  /**
   * Return an author's own submissions (defaults to listings `30402` and stalls `30017`)
   * across all moderation statuses so merchants can track pending/rejected/approved items.
   * Strictly excludes `kind: 1059`.
   */
  getAuthorSubmissions(
    pubkey: string,
    kinds?: readonly number[],
  ): MerchantSubmissionDTO[] {
    const normPk = normalizePubkey(pubkey);
    if (!normPk) return [];

    const effectiveKinds = (
      kinds && kinds.length > 0
        ? kinds
        : [NOSTR_KINDS.LISTING, NOSTR_KINDS.MERCHANT_STALL]
    ).filter((k) => Number.isSafeInteger(k) && k !== NOSTR_KINDS.GIFT_WRAP);

    if (effectiveKinds.length === 0) return [];

    const placeholders = effectiveKinds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT id, pubkey, created_at, kind, d_tag, raw_json, moderation_status, moderated_by, moderated_at, moderation_reason
         FROM events
         WHERE pubkey = ? AND kind IN (${placeholders}) AND kind != ?
         ORDER BY created_at DESC, id ASC`,
      )
      .all(normPk, ...effectiveKinds, NOSTR_KINDS.GIFT_WRAP) as unknown as ModerationEventRow[];

    return rows.map(rowToMerchantSubmission);
  }

  /** Aggregate public event counts by moderation status & entity type for admin dashboards. */
  countByModerationStatus(): ModerationStatusBreakdown {
    const all = createEmptyModerationCounts();
    const listings = createEmptyModerationCounts();
    const stalls = createEmptyModerationCounts();
    const reviews = createEmptyModerationCounts();
    let totalPublicEvents = 0;

    const rows = this.stmtCountByModeration.all(NOSTR_KINDS.GIFT_WRAP) as unknown as Array<{
      kind: number;
      moderation_status: string;
      cnt: number;
    }>;

    for (const row of rows) {
      const kind = Number(row.kind);
      const count = Number(row.cnt);
      const status: ModerationStatus = isModerationStatus(row.moderation_status)
        ? row.moderation_status
        : 'approved';

      totalPublicEvents += count;
      all[status] += count;

      if (kind === NOSTR_KINDS.LISTING) {
        listings[status] += count;
      } else if (kind === NOSTR_KINDS.MERCHANT_STALL) {
        stalls[status] += count;
      } else if (kind === NOSTR_KINDS.REVIEW || kind === NOSTR_KINDS.REVIEW_REPLY) {
        reviews[status] += count;
      }
    }

    const merchantRow = this.stmtCountMerchants.get(
      NOSTR_KINDS.MERCHANT_STALL,
      NOSTR_KINDS.LISTING,
    ) as { cnt: number } | undefined;

    return {
      all,
      listings,
      stalls,
      reviews,
      totalPublicEvents,
      activeApprovedListings: this.countActiveListings(),
      merchantCount: merchantRow ? Number(merchantRow.cnt) : 0,
    };
  }

  isDeleted(targetId: string, authorPubkey?: string): boolean {
    if (authorPubkey) {
      return this.stmtIsDeletedForAuthor.get(targetId, authorPubkey) !== undefined;
    }
    return this.stmtIsDeletedAny.get(targetId) !== undefined;
  }

  countEvents(): number {
    const row = this.stmtCountEvents.get() as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  countActiveListings(): number {
    const row = this.stmtCountActiveListings.get(NOSTR_KINDS.LISTING) as
      | { cnt: number }
      | undefined;
    return row ? Number(row.cnt) : 0;
  }
}
