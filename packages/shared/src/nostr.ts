import { getEventHash, nip19, verifyEvent } from 'nostr-tools';

export const NOSTR_KINDS = {
  METADATA: 0,
  DELETION: 5,
  SEAL: 13,
  PRIVATE_DM: 14,
  GIFT_WRAP: 1059,
  ORDER_STEP: 1420,
  DM_RELAY_LIST: 10050,
  AUTH: 22242,
  BLOSSOM_AUTH: 24242,
  MERCHANT_STALL: 30017,
  LISTING: 30402,
  ORDER_RECEIPT: 30403,
  REVIEW: 30404,
  REVIEW_REPLY: 30405,
} as const;

export type NostrKind = (typeof NOSTR_KINDS)[keyof typeof NOSTR_KINDS];

/** Public marketplace kinds readable without NIP-42 authentication or paywall. */
export const PUBLIC_MARKETPLACE_KINDS: readonly number[] = [
  NOSTR_KINDS.METADATA,
  NOSTR_KINDS.DELETION,
  NOSTR_KINDS.MERCHANT_STALL,
  NOSTR_KINDS.LISTING,
  NOSTR_KINDS.ORDER_RECEIPT,
  NOSTR_KINDS.REVIEW,
  NOSTR_KINDS.REVIEW_REPLY,
] as const;

export const PROTECTED_TAG: readonly [string] = ['-'] as const;

export const DEFAULT_PROFILE_RELAYS: readonly string[] = [
  'wss://purplepag.es',
  'wss://relay.primal.net',
  'wss://indexer.coracle.social',
];

/** Default public discovery relays queried for NIP-17 `kind: 10050` DM relay lists. */
export const DEFAULT_DM_DISCOVERY_RELAYS: readonly string[] = [
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://indexer.coracle.social',
  'wss://relay.ditto.pub',
];

export const MAX_DM_RELAYS_PER_USER = 20;

export interface DmRelayList {
  pubkey: string;
  relays: string[];
  createdAt: number;
  eventId: string;
}

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface UnsignedEventTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export interface NostrFilter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  /** NIP-50 full-text search query (backed by SQLite FTS5). */
  search?: string;
  [tagFilter: `#${string}`]: string[] | undefined;
}

export interface UserProfile {
  pubkey: string;
  npub: string;
  name?: string;
  displayName?: string;
  picture?: string;
  banner?: string;
  nip05?: string;
  about?: string;
  website?: string;
  lud16?: string;
  updatedAt: number;
}

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const NOSTR_MENTION_RE = /nostr:(?:npub1|nprofile1)[023456789acdefghjklmnpqrstuvwxyz]+/gi;

export function isPublicMarketplaceKind(kind: number): boolean {
  return PUBLIC_MARKETPLACE_KINDS.includes(kind);
}

/** NIP-01 addressable (parameterized replaceable) event kinds: 30000 <= kind < 40000. */
export function isAddressableKind(kind: number): boolean {
  return Number.isInteger(kind) && kind >= 30000 && kind < 40000;
}

/** NIP-01 replaceable event kinds: 0, 3, or 10000 <= kind < 20000. */
export function isReplaceableKind(kind: number): boolean {
  return (
    kind === 0 ||
    kind === 3 ||
    (Number.isInteger(kind) && kind >= 10000 && kind < 20000)
  );
}

/**
 * Normalize a Nostr pubkey from 64-char hex, `npub1...`, or `nprofile1...`
 * (optionally prefixed with `nostr:`) into lowercase 64-char hex.
 */
export function normalizePubkey(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let raw = input.trim();
  if (!raw) return null;
  if (raw.toLowerCase().startsWith('nostr:')) {
    raw = raw.slice(6).trim();
  }
  if (HEX_64_RE.test(raw)) {
    return raw.toLowerCase();
  }
  if (raw.toLowerCase().startsWith('npub1') || raw.toLowerCase().startsWith('nprofile1')) {
    try {
      const decoded = nip19.decode(raw);
      if (decoded.type === 'npub' && HEX_64_RE.test(decoded.data)) {
        return decoded.data.toLowerCase();
      }
      if (decoded.type === 'nprofile' && HEX_64_RE.test(decoded.data.pubkey)) {
        return decoded.data.pubkey.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function pubkeyToNpub(pubkeyHex: string): string {
  const normalized = normalizePubkey(pubkeyHex);
  if (!normalized) {
    throw new Error(`Invalid pubkey: ${pubkeyHex}`);
  }
  return nip19.npubEncode(normalized);
}

export function truncateNpub(npubOrHex: string, head = 10, tail = 6): string {
  const trimmed = npubOrHex.trim();
  const npub = HEX_64_RE.test(trimmed)
    ? nip19.npubEncode(trimmed.toLowerCase())
    : trimmed;
  if (npub.length <= head + tail + 1) return npub;
  return `${npub.slice(0, head)}…${npub.slice(-tail)}`;
}

/**
 * Normalize a WebSocket relay URL for strict NIP-42 `relay` tag comparison:
 * - requires `ws:` or `wss:`
 * - lowercases scheme and hostname
 * - strips default ports (80 for ws, 443 for wss)
 * - strips trailing slashes from pathname
 */
export function normalizeRelayUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== 'ws:' && protocol !== 'wss:') {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  let port = url.port;
  if ((protocol === 'ws:' && port === '80') || (protocol === 'wss:' && port === '443')) {
    port = '';
  }
  const host = port ? `${hostname}:${port}` : hostname;
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${protocol}//${host}${pathname}`;
}

/** Check whether a Nostr event contains the NIP-70 protected tag `["-"]`. */
export function hasProtectedTag(event: Pick<NostrEvent, 'tags'>): boolean {
  if (!Array.isArray(event.tags)) return false;
  return event.tags.some((t) => Array.isArray(t) && t.length === 1 && t[0] === '-');
}

/** Return a copy of `tags` guaranteed to include the NIP-70 `["-"]` tag. */
export function ensureProtectedTag(tags: string[][]): string[][] {
  const alreadyHas = tags.some((t) => Array.isArray(t) && t.length === 1 && t[0] === '-');
  if (alreadyHas) {
    return tags.map((t) => [...t]);
  }
  return [['-'], ...tags.map((t) => [...t])];
}

/** Extract the first non-empty tag value matching `name`. */
export function getTagValue(tags: readonly string[][] | undefined, name: string): string | null {
  if (!Array.isArray(tags)) return null;
  const found = tags.find(
    (t) => Array.isArray(t) && t[0] === name && typeof t[1] === 'string' && t[1].length > 0,
  );
  return found ? found[1] : null;
}

/** Extract all non-empty tag values matching `name`. */
export function getAllTagValues(tags: readonly string[][] | undefined, name: string): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === name && typeof t[1] === 'string' && t[1].length > 0) {
      out.push(t[1]);
    }
  }
  return out;
}

/** Extract unique lowercase 64-hex pubkeys from `["p", pubkey]` tags in an event. */
export function getPTagPubkeys(tags: readonly string[][]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== 'p' || typeof tag[1] !== 'string') continue;
    const pk = normalizePubkey(tag[1]);
    if (pk && !seen.has(pk)) {
      seen.add(pk);
      out.push(pk);
    }
  }
  return out;
}

/**
 * Extract unique lowercase 64-hex pubkeys referenced via NIP-27 `nostr:npub1...`
 * or `nostr:nprofile1...` URIs in `content` (ignoring fenced code blocks and inline code).
 */
export function extractMentionedPubkeys(content: string): string[] {
  if (!content) return [];
  const stripped = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
  const out: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(NOSTR_MENTION_RE.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const pk = normalizePubkey(match[0]);
    if (pk && !seen.has(pk)) {
      seen.add(pk);
      out.push(pk);
    }
  }
  return out;
}

/** Build an unsigned NIP-42 `kind: 22242` authentication event template. */
export function buildAuthTemplate(
  relayUrl: string,
  challenge: string,
  createdAt = Math.floor(Date.now() / 1000),
): UnsignedEventTemplate {
  const normalized = normalizeRelayUrl(relayUrl) ?? relayUrl;
  return {
    kind: NOSTR_KINDS.AUTH,
    created_at: createdAt,
    tags: [
      ['relay', normalized],
      ['challenge', challenge],
    ],
    content: '',
  };
}

/**
 * Build a NIP-09 `kind: 5` deletion request event template.
 * Supports deleting by event ID (`targetIds` -> `e` tags) and/or addressable
 * coordinate (`targetAddresses` -> `a` tags, e.g. `30402:<pubkey>:<slug>`).
 */
export function buildDeletionTemplate(input: {
  targetIds?: readonly string[];
  targetAddresses?: readonly string[];
  targetKind?: number;
  reason?: string;
  protect?: boolean;
  createdAt?: number;
}): UnsignedEventTemplate {
  const tags: string[][] = [];
  if (input.protect) {
    tags.push(['-']);
  }
  for (const id of input.targetIds ?? []) {
    const trimmed = id.trim().toLowerCase();
    if (trimmed) tags.push(['e', trimmed]);
  }
  for (const addr of input.targetAddresses ?? []) {
    const trimmed = addr.trim();
    if (trimmed) tags.push(['a', trimmed]);
  }
  if (input.targetKind !== undefined) {
    tags.push(['k', String(input.targetKind)]);
  }
  return {
    kind: NOSTR_KINDS.DELETION,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: input.reason ?? '',
  };
}

function verifyNostrEventSignature(event: NostrEvent): boolean {
  if (
    !event ||
    typeof event.id !== 'string' ||
    typeof event.pubkey !== 'string' ||
    typeof event.sig !== 'string' ||
    typeof event.content !== 'string' ||
    typeof event.created_at !== 'number' ||
    !Number.isSafeInteger(event.created_at) ||
    !Array.isArray(event.tags)
  ) {
    return false;
  }
  try {
    const clean: NostrEvent = {
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags.map((t) => [...t]),
      content: event.content,
      sig: event.sig,
    };
    return getEventHash(clean) === clean.id && verifyEvent(clean) === true;
  } catch {
    return false;
  }
}

/**
 * Parse a NIP-17 DM relay list (`kind: 10050`) event into normalized, deduplicated
 * WebSocket relay URLs (preserving order, capped at `MAX_DM_RELAYS_PER_USER`).
 */
export function parseDmRelayListEvent(event: NostrEvent): DmRelayList | null {
  if (!event || event.kind !== NOSTR_KINDS.DM_RELAY_LIST) return null;
  const pubkey = normalizePubkey(event.pubkey);
  if (!pubkey) return null;
  if (typeof event.id !== 'string' || !event.id.trim()) return null;
  if (typeof event.created_at !== 'number' || !Number.isSafeInteger(event.created_at)) return null;
  if (!Array.isArray(event.tags)) return null;

  const relays: string[] = [];
  const seen = new Set<string>();
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.length < 2 || tag[0] !== 'relay') continue;
    const normalized = normalizeRelayUrl(tag[1]);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    relays.push(normalized);
    if (relays.length >= MAX_DM_RELAYS_PER_USER) break;
  }

  return {
    pubkey,
    relays,
    createdAt: event.created_at,
    eventId: event.id.toLowerCase(),
  };
}

/**
 * Select the single newest valid NIP-17 `kind: 10050` DM relay list for `targetPubkey`
 * across events collected from discovery relays (NIP-01 replaceable semantics:
 * highest `created_at`, tie-breaking on lexicographically lowest `id`).
 *
 * Verifies canonical event hash and BIP-340 Schnorr signature by default so relays
 * cannot spoof a user's DM relay list.
 */
export function selectLatestDmRelayList(
  events: readonly NostrEvent[],
  targetPubkey: string,
  options?: { verifySignatures?: boolean },
): DmRelayList | null {
  const normTarget = normalizePubkey(targetPubkey);
  if (!normTarget || !Array.isArray(events) || events.length === 0) return null;
  const shouldVerify = options?.verifySignatures !== false;

  let winner: DmRelayList | null = null;
  for (const ev of events) {
    if (!ev || ev.kind !== NOSTR_KINDS.DM_RELAY_LIST) continue;
    if (normalizePubkey(ev.pubkey) !== normTarget) continue;
    if (shouldVerify && !verifyNostrEventSignature(ev)) continue;

    const parsed = parseDmRelayListEvent(ev);
    if (!parsed) continue;

    if (
      !winner ||
      parsed.createdAt > winner.createdAt ||
      (parsed.createdAt === winner.createdAt && parsed.eventId < winner.eventId)
    ) {
      winner = parsed;
    }
  }

  return winner;
}
