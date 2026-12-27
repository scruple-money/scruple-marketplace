import type { SQLInputValue } from 'node:sqlite';
import { NOSTR_KINDS, type NostrEvent, type NostrFilter } from '@scruple-marketplace/shared';
import { DEFAULT_RELAY_LIMITS } from './nip11.js';

const SINGLE_LETTER_TAG_FILTER_RE = /^#[a-zA-Z]$/;
const TAG_FILTER_KEY_RE = /^#[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const MAX_SEARCH_QUERY_LENGTH = 500;

export type FilterValidationResult =
  | { ok: true; filter: NostrFilter }
  | { ok: false; error: string };

export interface CompiledSqlQuery {
  sql: string;
  params: SQLInputValue[];
}

export interface FilterVisibilityOptions {
  /** Exclude all `kind: 1059` gift wraps (used for unauthenticated queries). */
  excludeGiftWraps?: boolean;
  /**
   * For authenticated queries, restrict any returned `kind: 1059` events to those
   * carrying a `["p", pk]` tag matching one of these pubkeys.
   */
  giftWrapRecipientPubkeys?: readonly string[];
  /**
   * Include non-approved (`pending`, `rejected`, `removed`) events.
   * Default `false`: all public `REQ` and NIP-50 queries strictly require
   * `e.moderation_status = 'approved'`.
   */
  includeUnapproved?: boolean;
}

/**
 * Validate and normalize a raw NIP-01 / NIP-50 filter object, clamping `limit`
 * to `maxLimit`. Supports both standard single-letter tag filters (`#e`, `#p`,
 * `#t`, `#d`, `#a`, `#E`, etc.) and marketplace multi-letter tag filters
 * (`#category`, `#type`, `#rail`, `#status`, etc.) plus NIP-50 `search`.
 */
export function validateFilter(
  raw: unknown,
  maxLimit = DEFAULT_RELAY_LIMITS.max_limit,
): FilterValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'filter must be a JSON object' };
  }

  const input = raw as Record<string, unknown>;
  const out: NostrFilter = {};

  if (input.ids !== undefined) {
    if (!Array.isArray(input.ids) || !input.ids.every((v) => typeof v === 'string')) {
      return { ok: false, error: 'filter.ids must be an array of strings' };
    }
    out.ids = input.ids.map((s) => s.toLowerCase());
  }

  if (input.authors !== undefined) {
    if (!Array.isArray(input.authors) || !input.authors.every((v) => typeof v === 'string')) {
      return { ok: false, error: 'filter.authors must be an array of strings' };
    }
    out.authors = input.authors.map((s) => s.toLowerCase());
  }

  if (input.kinds !== undefined) {
    if (
      !Array.isArray(input.kinds) ||
      !input.kinds.every((k) => typeof k === 'number' && Number.isSafeInteger(k) && k >= 0)
    ) {
      return { ok: false, error: 'filter.kinds must be an array of non-negative integers' };
    }
    out.kinds = [...input.kinds];
  }

  if (input.since !== undefined) {
    if (typeof input.since !== 'number' || !Number.isSafeInteger(input.since)) {
      return { ok: false, error: 'filter.since must be an integer' };
    }
    out.since = input.since;
  }

  if (input.until !== undefined) {
    if (typeof input.until !== 'number' || !Number.isSafeInteger(input.until)) {
      return { ok: false, error: 'filter.until must be an integer' };
    }
    out.until = input.until;
  }

  if (input.limit !== undefined) {
    if (
      typeof input.limit !== 'number' ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 0
    ) {
      return { ok: false, error: 'filter.limit must be a non-negative integer' };
    }
    out.limit = Math.min(input.limit, maxLimit);
  }

  if (input.search !== undefined) {
    if (typeof input.search !== 'string') {
      return { ok: false, error: 'filter.search must be a string' };
    }
    if (input.search.length > MAX_SEARCH_QUERY_LENGTH) {
      return {
        ok: false,
        error: `filter.search exceeds maximum ${MAX_SEARCH_QUERY_LENGTH} characters`,
      };
    }
    const trimmed = input.search.trim();
    if (trimmed.length > 0) {
      out.search = trimmed;
    }
  }

  for (const [key, value] of Object.entries(input)) {
    if (
      key === 'ids' ||
      key === 'authors' ||
      key === 'kinds' ||
      key === 'since' ||
      key === 'until' ||
      key === 'limit' ||
      key === 'search'
    ) {
      continue;
    }
    if (TAG_FILTER_KEY_RE.test(key)) {
      if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
        return { ok: false, error: `filter.${key} must be an array of strings` };
      }
      out[key as `#${string}`] = [...value];
    }
  }

  return { ok: true, filter: out };
}

function tokenizeSearchTerms(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .split(/[\s,.;:!?()[\]{}"'`~^*|\\/<>@#$%&=+]+/)
    .map((t) => t.replace(/^-+|-+$/g, '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 16);
}

function normalizeForLiveSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function matchesSearchInMemory(event: NostrEvent, rawSearch: string): boolean {
  // Encrypted gift wraps are never searchable
  if (event.kind === NOSTR_KINDS.GIFT_WRAP) {
    return false;
  }
  const tokens = tokenizeSearchTerms(normalizeForLiveSearch(rawSearch));
  if (tokens.length === 0) {
    return false;
  }

  const parts: string[] = [];
  if (event.kind === NOSTR_KINDS.METADATA) {
    try {
      const meta = JSON.parse(event.content) as Record<string, unknown>;
      for (const field of ['display_name', 'name', 'nip05', 'about']) {
        if (typeof meta[field] === 'string') parts.push(meta[field]);
      }
    } catch {
      return false;
    }
  } else {
    parts.push(event.content);
    for (const tag of event.tags) {
      if (!Array.isArray(tag) || tag.length < 2) continue;
      const name = tag[0];
      if (
        name === 'title' ||
        name === 'name' ||
        name === 'summary' ||
        name === 't' ||
        name === 'category' ||
        name === 'type' ||
        name === 'location' ||
        name === 'condition' ||
        name === 'turnaround' ||
        name === 'deliverable' ||
        name === 'rail' ||
        name === 'status' ||
        name === 'shipping_origin'
      ) {
        parts.push(tag[1]);
      } else if (name === 'spec') {
        if (typeof tag[1] === 'string') parts.push(tag[1]);
        if (typeof tag[2] === 'string') parts.push(tag[2]);
      } else if (name === 'shipping') {
        if (typeof tag[2] === 'string') parts.push(tag[2]);
        if (typeof tag[4] === 'string') parts.push(tag[4]);
      }
    }
  }

  const haystack = normalizeForLiveSearch(parts.join(' '));
  const words = haystack.split(/[^a-z0-9_]+/).filter(Boolean);
  return tokens.every((token) => words.some((word) => word.startsWith(token)));
}

/**
 * In-memory NIP-01 + NIP-50 filter match for live WebSocket subscription fanout.
 * All conditions within a filter are logically ANDed; values inside each array are ORed.
 * Tag names (`#E` vs `#e`, `#P` vs `#p`, `#category`, etc.) are matched with exact case sensitivity.
 */
export function matchesFilter(event: NostrEvent, filter: NostrFilter): boolean {
  if (filter.ids !== undefined) {
    if (!filter.ids.includes(event.id)) {
      return false;
    }
  }

  if (filter.authors !== undefined) {
    if (!filter.authors.includes(event.pubkey)) {
      return false;
    }
  }

  if (filter.kinds !== undefined) {
    if (!filter.kinds.includes(event.kind)) {
      return false;
    }
  }

  if (filter.since !== undefined && event.created_at < filter.since) {
    return false;
  }

  if (filter.until !== undefined && event.created_at > filter.until) {
    return false;
  }

  if (filter.search !== undefined && filter.search.trim().length > 0) {
    if (!matchesSearchInMemory(event, filter.search)) {
      return false;
    }
  }

  for (const [key, wantedValues] of Object.entries(filter)) {
    if (!TAG_FILTER_KEY_RE.test(key) || wantedValues === undefined) {
      continue;
    }
    if (!Array.isArray(wantedValues) || wantedValues.length === 0) {
      return false;
    }
    const tagName = key.slice(1);
    const hasTagMatch = event.tags.some(
      (tag) => tag.length >= 2 && tag[0] === tagName && wantedValues.includes(tag[1]),
    );
    if (!hasTagMatch) {
      return false;
    }
  }

  return true;
}

/**
 * NIP-01 multi-filter match (logical OR across filters in a `REQ`).
 */
export function matchesAnyFilter(event: NostrEvent, filters: readonly NostrFilter[]): boolean {
  for (const filter of filters) {
    if (matchesFilter(event, filter)) {
      return true;
    }
  }
  return false;
}

/**
 * Compile a validated NIP-01 filter into a safe parameterized SQL query against
 * `events` and `event_tags` using `COLLATE BINARY` for strict case-sensitive
 * single-letter tag lookups (`#e`, `#p`, `#t`, `#a`, `#d`, etc.) and `json_each`
 * for multi-letter tag filters (`#category`, `#rail`, `#type`, `#status`, etc.).
 *
 * Returns `null` when the filter is unsatisfiable (e.g., empty array condition,
 * `since > until`, or `limit === 0`).
 */
export function compileFilterToSql(
  filter: NostrFilter,
  maxLimit = DEFAULT_RELAY_LIMITS.max_limit,
  visibility?: FilterVisibilityOptions,
): CompiledSqlQuery | null {
  const effectiveLimit =
    filter.limit !== undefined ? Math.min(filter.limit, maxLimit) : maxLimit;
  if (effectiveLimit <= 0) {
    return null;
  }

  if (
    filter.since !== undefined &&
    filter.until !== undefined &&
    filter.since > filter.until
  ) {
    return null;
  }

  const conditions: string[] = [];
  const params: SQLInputValue[] = [];

  if (!visibility?.includeUnapproved) {
    conditions.push("e.moderation_status = 'approved'");
  }

  if (filter.ids !== undefined) {
    if (filter.ids.length === 0) return null;
    const placeholders = filter.ids.map(() => '?').join(', ');
    conditions.push(`e.id IN (${placeholders})`);
    params.push(...filter.ids);
  }

  if (filter.authors !== undefined) {
    if (filter.authors.length === 0) return null;
    const placeholders = filter.authors.map(() => '?').join(', ');
    conditions.push(`e.pubkey IN (${placeholders})`);
    params.push(...filter.authors);
  }

  if (filter.kinds !== undefined) {
    if (filter.kinds.length === 0) return null;
    const placeholders = filter.kinds.map(() => '?').join(', ');
    conditions.push(`e.kind IN (${placeholders})`);
    params.push(...filter.kinds);
  }

  if (filter.since !== undefined) {
    conditions.push('e.created_at >= ?');
    params.push(filter.since);
  }

  if (filter.until !== undefined) {
    conditions.push('e.created_at <= ?');
    params.push(filter.until);
  }

  // Gift-wrap (`kind: 1059`) privacy isolation enforced directly in SQL before LIMIT
  if (visibility?.excludeGiftWraps) {
    conditions.push('e.kind != ?');
    params.push(NOSTR_KINDS.GIFT_WRAP);
  } else if (visibility?.giftWrapRecipientPubkeys !== undefined) {
    if (visibility.giftWrapRecipientPubkeys.length === 0) {
      conditions.push('e.kind != ?');
      params.push(NOSTR_KINDS.GIFT_WRAP);
    } else {
      const pPlaceholders = visibility.giftWrapRecipientPubkeys.map(() => '?').join(', ');
      conditions.push(
        `(e.kind != ? OR EXISTS (SELECT 1 FROM event_tags p_iso WHERE p_iso.event_id = e.id AND p_iso.tag_name COLLATE BINARY = 'p' AND p_iso.tag_value COLLATE BINARY IN (${pPlaceholders})))`,
      );
      params.push(NOSTR_KINDS.GIFT_WRAP, ...visibility.giftWrapRecipientPubkeys);
    }
  }

  const singleLetterTagFilters: Array<{ tagName: string; values: string[] }> = [];
  const multiLetterTagFilters: Array<{ tagName: string; values: string[] }> = [];

  for (const [key, wantedValues] of Object.entries(filter)) {
    if (!TAG_FILTER_KEY_RE.test(key) || wantedValues === undefined) {
      continue;
    }
    if (!Array.isArray(wantedValues) || wantedValues.length === 0) {
      return null;
    }
    const tagName = key.slice(1);
    if (SINGLE_LETTER_TAG_FILTER_RE.test(key)) {
      singleLetterTagFilters.push({ tagName, values: wantedValues });
    } else {
      multiLetterTagFilters.push({ tagName, values: wantedValues });
    }
  }

  // Multi-letter tag filters (e.g. `#category`, `#rail`, `#type`, `#status`) use json_each
  // on `events.tags_json` so they work uniformly across stored and directly-seeded rows.
  for (const mtf of multiLetterTagFilters) {
    const placeholders = mtf.values.map(() => '?').join(', ');
    conditions.push(
      `EXISTS (SELECT 1 FROM json_each(e.tags_json) AS jt WHERE json_extract(jt.value, '$[0]') = ? AND json_extract(jt.value, '$[1]') IN (${placeholders}))`,
    );
    params.push(mtf.tagName, ...mtf.values);
  }

  if (singleLetterTagFilters.length === 0) {
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT e.id, e.kind, e.created_at, e.raw_json FROM events e ${whereClause} ORDER BY e.created_at DESC, e.id ASC LIMIT ?`;
    params.push(effectiveLimit);
    return { sql, params };
  }

  const joins: string[] = [];
  const tagConditions: string[] = [];
  const tagParams: SQLInputValue[] = [];

  singleLetterTagFilters.forEach((tf, idx) => {
    const alias = `et${idx}`;
    if (idx > 0) {
      joins.push(`INNER JOIN event_tags ${alias} ON ${alias}.event_id = e.id`);
    }
    const placeholders = tf.values.map(() => '?').join(', ');
    tagConditions.push(
      `${alias}.tag_name COLLATE BINARY = ? AND ${alias}.tag_value COLLATE BINARY IN (${placeholders})`,
    );
    tagParams.push(tf.tagName, ...tf.values);
  });

  const allConditions = [...tagConditions, ...conditions];
  const allParams: SQLInputValue[] = [...tagParams, ...params, effectiveLimit];
  const joinSql = joins.length > 0 ? ` ${joins.join(' ')}` : '';
  const sql = `SELECT DISTINCT e.id, e.kind, e.created_at, e.raw_json FROM event_tags et0 INNER JOIN events e ON e.id = et0.event_id${joinSql} WHERE ${allConditions.join(' AND ')} ORDER BY e.created_at DESC, e.id ASC LIMIT ?`;

  return { sql, params: allParams };
}
