import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  NOSTR_KINDS,
  PENDING_REVIEW_OK_MESSAGE,
  hasProtectedTag,
  normalizePubkey,
  type ModerationPolicy,
  type NostrEvent,
  type NostrFilter,
} from '@scruple-marketplace/shared';
import {
  matchesAnyFilter,
  validateFilter,
  type FilterVisibilityOptions,
} from './filters.js';
import { DEFAULT_RELAY_LIMITS, type RelayLimits } from './nip11.js';
import {
  DEFAULT_AUTH_WINDOW_SECONDS,
  generateAuthChallenge,
  isValidNostrEventShape,
  verifyAuthEvent,
  verifyEventSignature,
} from './nip42.js';
import { SlidingWindowRateLimiter } from './rate-limiter.js';
import type { SQLiteEventStore } from './store.js';
import { validateMarketplaceEvent } from './validation.js';

export const MIN_EVENT_CREATED_AT = 1577836800; // 2020-01-01T00:00:00Z
export const MAX_FUTURE_DRIFT_SECONDS = 900; // 15 minutes
export const DEFAULT_RATE_LIMIT_PER_MIN = 60;

export const PRIVATE_REQ_AUTH_REQUIRED_MESSAGE =
  'auth-required: authenticate via NIP-42 to read private messages and orders';
export const GIFT_WRAP_RESTRICTED_MESSAGE =
  'restricted: kind 1059 requires #p matching authenticated pubkey';
export const EVENT_AUTH_REQUIRED_MESSAGE =
  'auth-required: authenticate via NIP-42 before publishing';
export const PUBKEY_BLOCKED_MESSAGE = 'blocked: pubkey is blocked';
export const WRITE_ALLOWLIST_MESSAGE = 'restricted: pubkey not on write allowlist';
export const RATE_LIMITED_MESSAGE = 'rate-limited: too many events';
export const AUTHOR_MISMATCH_MESSAGE =
  'restricted: event pubkey must match authenticated pubkey';
export const NIP70_REQUIRED_MESSAGE =
  'blocked: only protected events ("-" tag) are accepted';
export { PENDING_REVIEW_OK_MESSAGE };

export interface ActiveSubscription {
  filters: NostrFilter[];
  allowGiftWraps: boolean;
}

export interface RelayConnectionState {
  id: string;
  ws: WebSocket;
  challenge: string;
  authedPubkeys: Set<string>;
  subscriptions: Map<string, ActiveSubscription>;
  connectedAt: number;
  isAlive: boolean;
}

export interface NostrRelayOptions {
  relayPublicUrl: string;
  additionalAllowedRelayUrls?: readonly string[];
  eventStore: SQLiteEventStore;
  wsPaths?: readonly string[];
  requireNip70?: boolean;
  writeAllowlistPubkeys?: readonly string[];
  blockedPubkeys?: readonly string[];
  adminPubkeys?: readonly string[];
  defaultModerationPolicy?: Partial<ModerationPolicy>;
  rateLimitPerMin?: number;
  authWindowSeconds?: number;
  maxConnections?: number;
  pingIntervalMs?: number;
  limits?: Partial<RelayLimits>;
  nowMs?: () => number;
}

function normalizeUpgradePath(rawUrl: string | undefined): string {
  try {
    const parsed = new URL(rawUrl ?? '/', 'http://localhost');
    const trimmed = parsed.pathname.replace(/\/+$/, '');
    return trimmed === '' ? '/' : trimmed;
  } catch {
    return '/';
  }
}

function rawDataToUtf8(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function rawDataByteLength(data: RawData): number {
  if (typeof data === 'string') return Buffer.byteLength(data, 'utf8');
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((sum, buf) => sum + buf.byteLength, 0);
  return data.byteLength;
}

function normalizePubkeySet(values?: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of values ?? []) {
    const norm = normalizePubkey(raw);
    if (norm) out.add(norm);
  }
  return out;
}

/**
 * NIP-59 / NIP-17 recipient privacy isolation:
 * `kind: 1059` gift wraps may ONLY be delivered to connections authenticated
 * as a pubkey listed in the event's `["p", <pubkey>]` tags.
 */
export function canConnectionReceiveEvent(
  event: Pick<NostrEvent, 'kind' | 'tags'>,
  authedPubkeys: ReadonlySet<string>,
): boolean {
  if (event.kind !== NOSTR_KINDS.GIFT_WRAP) {
    return true;
  }
  if (authedPubkeys.size === 0) {
    return false;
  }
  return event.tags.some(
    (tag) => tag.length >= 2 && tag[0] === 'p' && authedPubkeys.has(tag[1]),
  );
}

/**
 * Scope filters requesting strictly `kind: 1059` to the connection's authenticated
 * pubkeys so `#p` matches only the authenticated user both in SQL and live fanout.
 */
function scopeGiftWrapFiltersForConnection(
  filters: readonly NostrFilter[],
  authedPubkeys: ReadonlySet<string>,
): NostrFilter[] {
  return filters.map((filter) => {
    if (
      filter.kinds &&
      filter.kinds.length === 1 &&
      filter.kinds[0] === NOSTR_KINDS.GIFT_WRAP
    ) {
      const requestedP = filter['#p'];
      const allowedP =
        requestedP === undefined
          ? Array.from(authedPubkeys)
          : requestedP.filter((pk) => authedPubkeys.has(pk));
      return {
        ...filter,
        '#p': allowedP,
      };
    }
    return filter;
  });
}

/**
 * Scruple Marketplace Nostr Relay (`NIP-01` + `NIP-09` + `NIP-11` + `NIP-42` + `NIP-50` + `NIP-59` + `NIP-70` + `NIP-99`).
 *
 * - Open public `REQ` reads for marketplace kinds (`0`, `5`, `30017`, `30402`, `30403`, `30404`, `30405`) without paywall or auth.
 * - Strict `kind: 1059` privacy isolation: never returned unauthenticated, and when authenticated strictly scoped to `["p", authedPubkey]`.
 * - NIP-42 authenticated `EVENT` writes with author binding, optional NIP-70 enforcement, blocked/allowlist checks, sliding-window rate limits, and marketplace schema validation.
 */
export class NostrRelay {
  private readonly relayPublicUrl: string;
  private readonly additionalAllowedRelayUrls: readonly string[];
  private readonly eventStore: SQLiteEventStore;
  private readonly wsPaths: Set<string>;
  private readonly requireNip70: boolean;
  private readonly writeAllowlist: Set<string>;
  private readonly blockedPubkeys: Set<string>;
  private readonly adminPubkeys: Set<string>;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly authWindowSeconds: number;
  private readonly maxConnections: number;
  private readonly limits: RelayLimits;
  private readonly nowMs: () => number;
  private readonly wss: WebSocketServer;
  private readonly connections = new Map<string, RelayConnectionState>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: NostrRelayOptions) {
    this.relayPublicUrl = options.relayPublicUrl;
    this.additionalAllowedRelayUrls = options.additionalAllowedRelayUrls ?? [];
    this.eventStore = options.eventStore;
    this.wsPaths = new Set(
      (options.wsPaths ?? ['/', '/ws']).map((p) => {
        const trimmed = p.replace(/\/+$/, '');
        return trimmed === '' ? '/' : trimmed;
      }),
    );
    this.requireNip70 = options.requireNip70 ?? false;
    this.writeAllowlist = normalizePubkeySet(options.writeAllowlistPubkeys);
    this.blockedPubkeys = normalizePubkeySet(options.blockedPubkeys);
    this.adminPubkeys = normalizePubkeySet(options.adminPubkeys);
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.rateLimiter = new SlidingWindowRateLimiter({
      limitPerWindow: options.rateLimitPerMin ?? DEFAULT_RATE_LIMIT_PER_MIN,
      windowMs: 60_000,
      nowMs: this.nowMs,
    });
    this.authWindowSeconds = options.authWindowSeconds ?? DEFAULT_AUTH_WINDOW_SECONDS;
    this.maxConnections = options.maxConnections ?? 1000;
    this.limits = {
      ...DEFAULT_RELAY_LIMITS,
      ...options.limits,
    };

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.limits.max_message_length,
    });

    const pingIntervalMs = options.pingIntervalMs ?? 30_000;
    if (pingIntervalMs > 0) {
      this.pingTimer = setInterval(() => {
        this.runKeepalivePing();
      }, pingIntervalMs);
      this.pingTimer.unref();
    }
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /** Check whether a pubkey (hex or npub) is configured as a relay admin. */
  isAdminPubkey(pubkey: string): boolean {
    const norm = normalizePubkey(pubkey);
    return norm !== null && this.adminPubkeys.has(norm);
  }

  /** Return all configured normalized relay admin pubkeys. */
  getAdminPubkeys(): string[] {
    return Array.from(this.adminPubkeys);
  }

  private isPubkeyBlocked(pubkey: string): boolean {
    return this.blockedPubkeys.has(pubkey) || this.eventStore.isPubkeyBlocked(pubkey);
  }

  /**
   * Handle an HTTP `upgrade` event. Returns `true` if the path matched this relay
   * (either upgraded or rejected with 503), or `false` if the upgrade path is unrelated.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const pathname = normalizeUpgradePath(req.url);
    if (!this.wsPaths.has(pathname)) {
      return false;
    }

    if (this.closed || this.connections.size >= this.maxConnections) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return true;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.onConnection(ws);
    });
    return true;
  }

  /**
   * Convenience helper to attach this relay's `upgrade` handler to an `http.Server`.
   */
  attachToServer(server: HttpServer): void {
    server.on('upgrade', (req, socket, head) => {
      const handled = this.handleUpgrade(req, socket, head);
      if (!handled) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    });
  }

  private onConnection(ws: WebSocket): void {
    const conn: RelayConnectionState = {
      id: randomUUID(),
      ws,
      challenge: generateAuthChallenge(),
      authedPubkeys: new Set<string>(),
      subscriptions: new Map<string, ActiveSubscription>(),
      connectedAt: this.nowMs(),
      isAlive: true,
    };

    this.connections.set(conn.id, conn);

    ws.on('pong', () => {
      conn.isAlive = true;
    });

    ws.on('message', (data: RawData) => {
      conn.isAlive = true;
      this.onMessage(conn, data);
    });

    ws.on('close', () => {
      conn.subscriptions.clear();
      this.connections.delete(conn.id);
    });

    ws.on('error', () => {
      conn.subscriptions.clear();
      this.connections.delete(conn.id);
    });

    // Proactively issue NIP-42 challenge on connect; public readers may ignore it.
    this.sendJson(conn, ['AUTH', conn.challenge]);
  }

  private onMessage(conn: RelayConnectionState, data: RawData): void {
    if (rawDataByteLength(data) > this.limits.max_message_length) {
      this.sendJson(conn, ['NOTICE', 'error: message exceeds maximum length']);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDataToUtf8(data));
    } catch {
      this.sendJson(conn, ['NOTICE', 'error: invalid message format']);
      return;
    }

    if (!Array.isArray(parsed) || parsed.length < 2 || typeof parsed[0] !== 'string') {
      this.sendJson(conn, ['NOTICE', 'error: invalid message format']);
      return;
    }

    const verb = parsed[0];
    switch (verb) {
      case 'AUTH':
        this.handleAuth(conn, parsed[1]);
        break;
      case 'REQ':
        this.handleReq(conn, parsed.slice(1));
        break;
      case 'CLOSE':
        this.handleClose(conn, parsed[1]);
        break;
      case 'EVENT':
        this.handleEvent(conn, parsed[1]);
        break;
      default:
        this.sendJson(conn, ['NOTICE', 'error: invalid message format']);
        break;
    }
  }

  private handleAuth(conn: RelayConnectionState, rawEvent: unknown): void {
    const result = verifyAuthEvent(rawEvent, {
      expectedChallenge: conn.challenge,
      expectedRelayUrl: this.relayPublicUrl,
      additionalAllowedRelayUrls: this.additionalAllowedRelayUrls,
      authWindowSeconds: this.authWindowSeconds,
      nowSeconds: Math.floor(this.nowMs() / 1000),
    });

    if (!result.ok) {
      this.sendJson(conn, ['OK', result.eventId, false, result.reason]);
      return;
    }

    conn.authedPubkeys.add(result.pubkey);
    this.sendJson(conn, ['OK', result.eventId, true, '']);
  }

  private handleReq(conn: RelayConnectionState, args: unknown[]): void {
    const subId = args[0];
    if (
      typeof subId !== 'string' ||
      subId.length === 0 ||
      subId.length > this.limits.max_subid_length
    ) {
      this.sendJson(conn, ['NOTICE', 'error: invalid subscription id']);
      return;
    }

    const rawFilters = args.slice(1);
    if (rawFilters.length === 0 || rawFilters.length > this.limits.max_filters) {
      this.sendJson(conn, [
        'CLOSED',
        subId,
        `invalid: REQ must include between 1 and ${this.limits.max_filters} filters`,
      ]);
      return;
    }

    // 1. Validate all filters
    const validatedFilters: NostrFilter[] = [];
    for (const rawFilter of rawFilters) {
      const check = validateFilter(rawFilter, this.limits.max_limit);
      if (!check.ok) {
        this.sendJson(conn, ['CLOSED', subId, `invalid: ${check.error}`]);
        return;
      }
      validatedFilters.push(check.filter);
    }

    const isAuthenticated = conn.authedPubkeys.size > 0;
    const explicitlyRequestsGiftWrap = validatedFilters.some(
      (f) => Array.isArray(f.kinds) && f.kinds.includes(NOSTR_KINDS.GIFT_WRAP),
    );

    // 2. Strict `kind: 1059` privacy isolation on REQ
    if (explicitlyRequestsGiftWrap) {
      if (!isAuthenticated) {
        this.sendJson(conn, ['AUTH', conn.challenge]);
        this.sendJson(conn, ['CLOSED', subId, PRIVATE_REQ_AUTH_REQUIRED_MESSAGE]);
        return;
      }

      for (const filter of validatedFilters) {
        if (!Array.isArray(filter.kinds) || !filter.kinds.includes(NOSTR_KINDS.GIFT_WRAP)) {
          continue;
        }
        const requestedP = filter['#p'];
        if (requestedP !== undefined) {
          const hasMatchingAuthedP = requestedP.some((pk) => conn.authedPubkeys.has(pk));
          if (!hasMatchingAuthedP) {
            this.sendJson(conn, ['CLOSED', subId, GIFT_WRAP_RESTRICTED_MESSAGE]);
            return;
          }
        }
      }
    }

    // 3. Per-connection subscription limit (replacing an existing subId is allowed)
    if (
      !conn.subscriptions.has(subId) &&
      conn.subscriptions.size >= this.limits.max_subscriptions
    ) {
      this.sendJson(conn, [
        'CLOSED',
        subId,
        `restricted: maximum ${this.limits.max_subscriptions} concurrent subscriptions reached`,
      ]);
      return;
    }

    // 4. Query stored events with strict visibility scoping (unauthenticated queries exclude 1059)
    const visibility: FilterVisibilityOptions = isAuthenticated
      ? { giftWrapRecipientPubkeys: Array.from(conn.authedPubkeys) }
      : { excludeGiftWraps: true };

    const scopedFilters = isAuthenticated
      ? scopeGiftWrapFiltersForConnection(validatedFilters, conn.authedPubkeys)
      : validatedFilters;

    const storedRows = this.eventStore.queryRawEvents(
      scopedFilters,
      this.limits.max_limit,
      visibility,
    );

    const encodedSubId = JSON.stringify(subId);
    for (const row of storedRows) {
      if (row.kind === NOSTR_KINDS.GIFT_WRAP) {
        if (!isAuthenticated) continue;
        const ev = JSON.parse(row.raw_json) as NostrEvent;
        if (!canConnectionReceiveEvent(ev, conn.authedPubkeys)) continue;
      }
      this.sendRaw(conn, `["EVENT",${encodedSubId},${row.raw_json}]`);
    }
    this.sendJson(conn, ['EOSE', subId]);

    // 5. Register active subscription for live fanout
    conn.subscriptions.set(subId, {
      filters: scopedFilters,
      allowGiftWraps: isAuthenticated,
    });
  }

  private handleClose(conn: RelayConnectionState, subId: unknown): void {
    if (typeof subId !== 'string' || subId.length === 0) {
      this.sendJson(conn, ['NOTICE', 'error: invalid subscription id']);
      return;
    }
    conn.subscriptions.delete(subId);
  }

  private handleEvent(conn: RelayConnectionState, rawEvent: unknown): void {
    const candidateId =
      rawEvent &&
      typeof rawEvent === 'object' &&
      typeof (rawEvent as { id?: unknown }).id === 'string'
        ? (rawEvent as { id: string }).id
        : '';

    // 1. Structural & payload limits check
    if (!isValidNostrEventShape(rawEvent)) {
      this.sendJson(conn, ['OK', candidateId, false, 'invalid: malformed event']);
      return;
    }

    if (rawEvent.kind === NOSTR_KINDS.AUTH) {
      this.sendJson(conn, [
        'OK',
        rawEvent.id,
        false,
        'invalid: kind 22242 must be sent via AUTH',
      ]);
      return;
    }

    if (rawEvent.tags.length > this.limits.max_event_tags) {
      this.sendJson(conn, [
        'OK',
        rawEvent.id,
        false,
        `invalid: event exceeds maximum ${this.limits.max_event_tags} tags`,
      ]);
      return;
    }

    if (Buffer.byteLength(rawEvent.content, 'utf8') > this.limits.max_content_length) {
      this.sendJson(conn, [
        'OK',
        rawEvent.id,
        false,
        `invalid: event content exceeds maximum ${this.limits.max_content_length} bytes`,
      ]);
      return;
    }

    // 2. Mandatory NIP-42 authentication gate for ALL EVENT writes
    if (conn.authedPubkeys.size === 0) {
      this.sendJson(conn, ['AUTH', conn.challenge]);
      this.sendJson(conn, ['OK', rawEvent.id, false, EVENT_AUTH_REQUIRED_MESSAGE]);
      return;
    }

    // 3. Author identity, blockedPubkeys (static + live SQLite), writeAllowlistPubkeys, optional NIP-70
    let rateLimitKey: string;
    if (rawEvent.kind === NOSTR_KINDS.GIFT_WRAP) {
      const authedList = Array.from(conn.authedPubkeys);
      const nonBlockedAuthed = authedList.filter((pk) => !this.isPubkeyBlocked(pk));
      if (nonBlockedAuthed.length === 0 || this.isPubkeyBlocked(rawEvent.pubkey)) {
        this.sendJson(conn, ['OK', rawEvent.id, false, PUBKEY_BLOCKED_MESSAGE]);
        return;
      }

      if (this.writeAllowlist.size > 0) {
        const allowlisted = nonBlockedAuthed.find((pk) => this.writeAllowlist.has(pk));
        if (!allowlisted) {
          this.sendJson(conn, ['OK', rawEvent.id, false, WRITE_ALLOWLIST_MESSAGE]);
          return;
        }
        rateLimitKey = allowlisted;
      } else {
        rateLimitKey = nonBlockedAuthed[0];
      }
    } else {
      // Standard events MUST be authored by a pubkey authenticated on this connection
      if (!conn.authedPubkeys.has(rawEvent.pubkey)) {
        this.sendJson(conn, ['OK', rawEvent.id, false, AUTHOR_MISMATCH_MESSAGE]);
        return;
      }

      if (this.isPubkeyBlocked(rawEvent.pubkey)) {
        this.sendJson(conn, ['OK', rawEvent.id, false, PUBKEY_BLOCKED_MESSAGE]);
        return;
      }

      if (this.writeAllowlist.size > 0 && !this.writeAllowlist.has(rawEvent.pubkey)) {
        this.sendJson(conn, ['OK', rawEvent.id, false, WRITE_ALLOWLIST_MESSAGE]);
        return;
      }

      if (this.requireNip70 && !hasProtectedTag(rawEvent)) {
        this.sendJson(conn, ['OK', rawEvent.id, false, NIP70_REQUIRED_MESSAGE]);
        return;
      }

      rateLimitKey = rawEvent.pubkey;
    }

    // 4. Per-pubkey sliding-window rate limiting
    if (!this.rateLimiter.allow(rateLimitKey)) {
      this.sendJson(conn, ['OK', rawEvent.id, false, RATE_LIMITED_MESSAGE]);
      return;
    }

    // 5. Cryptographic ID & BIP-340 Schnorr signature verification + timestamp sanity
    if (!verifyEventSignature(rawEvent)) {
      this.sendJson(conn, ['OK', rawEvent.id, false, 'invalid: bad event id or signature']);
      return;
    }

    const nowSec = Math.floor(this.nowMs() / 1000);
    if (
      rawEvent.created_at > nowSec + MAX_FUTURE_DRIFT_SECONDS ||
      rawEvent.created_at < MIN_EVENT_CREATED_AT
    ) {
      this.sendJson(conn, ['OK', rawEvent.id, false, 'invalid: created_at out of allowed range']);
      return;
    }

    // 6. Marketplace schema & privacy-invariant validation
    const schemaCheck = validateMarketplaceEvent(rawEvent);
    if (!schemaCheck.ok) {
      this.sendJson(conn, ['OK', rawEvent.id, false, schemaCheck.reason]);
      return;
    }

    // 7. Persist (ephemeral / duplicate / replaceable / addressable / NIP-09 deletion / FTS5)
    const storeResult = this.eventStore.saveEvent(rawEvent);
    switch (storeResult.status) {
      case 'deleted_tombstone':
        this.sendJson(conn, ['OK', rawEvent.id, false, storeResult.reason]);
        return;
      case 'superseded':
        this.sendJson(conn, ['OK', rawEvent.id, false, storeResult.reason]);
        return;
      case 'duplicate':
        this.sendJson(conn, ['OK', rawEvent.id, true, 'duplicate: already have this event']);
        return;
      case 'ephemeral':
        this.sendJson(conn, ['OK', rawEvent.id, true, '']);
        this.broadcastEvent(rawEvent);
        return;
      case 'stored':
        if (storeResult.moderationStatus === 'pending') {
          this.sendJson(conn, ['OK', rawEvent.id, true, PENDING_REVIEW_OK_MESSAGE]);
          return;
        }
        if (storeResult.moderationStatus === 'approved') {
          this.sendJson(conn, ['OK', rawEvent.id, true, '']);
          this.broadcastEvent(rawEvent);
          return;
        }
        this.sendJson(conn, ['OK', rawEvent.id, true, '']);
        return;
    }
  }

  /**
   * Broadcast a newly approved public event to matching active WebSocket subscriptions.
   * Called by admin REST / MCP endpoints immediately after approving a queued submission.
   */
  publishApprovedEvent(event: NostrEvent): void {
    if (event.kind === NOSTR_KINDS.GIFT_WRAP) {
      return;
    }
    this.broadcastEvent(event);
  }

  /**
   * Fan out an accepted event to open subscribers:
   * - Public events fan out to all matching subscriptions (authenticated or unauthenticated).
   * - `kind: 1059` gift wraps fan out ONLY to authenticated subscriptions whose
   *   `authedPubkeys` contains a recipient `p` tag on the event.
   */
  broadcastEvent(event: NostrEvent): void {
    const isGiftWrap = event.kind === NOSTR_KINDS.GIFT_WRAP;

    for (const conn of this.connections.values()) {
      if (conn.ws.readyState !== WebSocket.OPEN) continue;
      if (conn.subscriptions.size === 0) continue;

      if (isGiftWrap && !canConnectionReceiveEvent(event, conn.authedPubkeys)) {
        continue;
      }

      for (const [subId, sub] of conn.subscriptions.entries()) {
        if (isGiftWrap && !sub.allowGiftWraps) continue;
        if (matchesAnyFilter(event, sub.filters)) {
          this.sendJson(conn, ['EVENT', subId, event]);
        }
      }
    }
  }

  private runKeepalivePing(): void {
    for (const conn of this.connections.values()) {
      if (conn.ws.readyState !== WebSocket.OPEN) {
        conn.subscriptions.clear();
        this.connections.delete(conn.id);
        continue;
      }
      if (!conn.isAlive) {
        conn.subscriptions.clear();
        this.connections.delete(conn.id);
        conn.ws.terminate();
        continue;
      }
      conn.isAlive = false;
      try {
        conn.ws.ping();
      } catch {
        conn.subscriptions.clear();
        this.connections.delete(conn.id);
        conn.ws.terminate();
      }
    }
  }

  private sendRaw(conn: RelayConnectionState, payload: string): void {
    if (conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(payload);
    }
  }

  private sendJson(conn: RelayConnectionState, payload: unknown): void {
    if (conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(JSON.stringify(payload));
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    for (const conn of this.connections.values()) {
      conn.subscriptions.clear();
      if (
        conn.ws.readyState === WebSocket.OPEN ||
        conn.ws.readyState === WebSocket.CONNECTING
      ) {
        conn.ws.close(1001, 'Relay shutting down');
      }
    }
    this.connections.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
