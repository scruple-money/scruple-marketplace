import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  isValidNostrEventShape,
  timingSafeStringEqual,
  verifyEventSignature,
} from '@scruple-marketplace/relay';
import {
  API_KEY_SCOPES,
  normalizePubkey,
  type ApiKeyScope,
  type ModerationPolicy,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import type { DatabaseSync } from '@scruple-marketplace/shared/db';
import type { ApiKeyService, AuthenticatedApiKey } from './api-keys.js';
import { firstHeaderValue, isHttpsRequest } from './cors.js';

export const SESSION_COOKIE_NAME = 'scruple_mkt_session';
export const SESSION_HMAC_KV_KEY = 'session_hmac_secret';
export const DEV_ADMIN_PUBKEYS_KV_KEY = 'dev_admin_pubkeys';
export const NIP98_HTTP_AUTH_KIND = 27235;
export const DEFAULT_CHALLENGE_TTL_SECONDS = 300; // 5 minutes
export const DEFAULT_SESSION_TTL_SECONDS = 604_800; // 7 days
export const DEFAULT_AUTH_SKEW_SECONDS = 120; // ±120 seconds
export const DEFAULT_MAX_ACTIVE_CHALLENGES = 10_000;
export const DEFAULT_MCP_ENDPOINT = '/mcp';

const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;

export interface AuthSessionResponseDTO {
  authenticated: boolean;
  pubkey: string | null;
  isAdmin: boolean;
  actorType: 'admin' | 'user' | 'api_key' | 'none';
  actorId: string | null;
  scopes: ApiKeyScope[];
  adminConfigured: boolean;
  devMode: boolean;
  policy: ModerationPolicy;
  mcpEndpoint: string;
}

export interface AuthChallengeDTO {
  challenge: string;
  expiresAt: number;
}

export interface AuthSessionServiceOptions {
  db: DatabaseSync;
  apiKeys: ApiKeyService;
  getPolicy: () => ModerationPolicy;
  configuredAdminPubkeys?: readonly string[];
  sessionSecret?: string | null;
  publicUrl?: string | null;
  nodeEnv: string;
  devMode: boolean;
  mcpEndpoint?: string;
  challengeTtlSeconds?: number;
  sessionTtlSeconds?: number;
  authSkewSeconds?: number;
  maxActiveChallenges?: number;
  nowSeconds?: () => number;
}

export type Nip98VerificationResult =
  | { ok: true; pubkey: string; event: NostrEvent }
  | { ok: false; message: string };

export type RequestAuthResult =
  | {
      ok: true;
      method: 'cookie' | 'nip98';
      pubkey: string;
      isAdmin: boolean;
      actorType: 'admin' | 'user';
      actorId: string;
      scopes: ApiKeyScope[];
    }
  | {
      ok: true;
      method: 'bearer';
      pubkey: null;
      isAdmin: false;
      actorType: 'api_key';
      actorId: string;
      scopes: ApiKeyScope[];
      apiKey: AuthenticatedApiKey;
    }
  | {
      ok: false;
      status: 401;
      error: string;
      message: string;
      hadCredentials: boolean;
    };

interface ChallengeEntry {
  pubkey: string | null;
  expiresAt: number;
}

interface SessionCookiePayload {
  pubkey: string;
  exp: number;
}

export function parseCookieHeader(
  rawCookie: string | string[] | undefined,
  cookieName: string,
): string | null {
  const header = Array.isArray(rawCookie) ? rawCookie.join('; ') : (rawCookie ?? '');
  if (!header) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    if (trimmed.slice(0, eqIdx).trim() === cookieName) {
      return trimmed.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

function getTagValues(event: NostrEvent, name: string): string[] {
  return event.tags
    .filter((t) => t.length >= 2 && t[0] === name && typeof t[1] === 'string')
    .map((t) => t[1]);
}

function normalizeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function buildExpectedRequestUrls(
  req: IncomingMessage,
  publicUrl: string | null,
): Set<string> {
  const urls = new Set<string>();
  let pathname = '/';
  let search = '';
  try {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    pathname = parsed.pathname;
    search = parsed.search;
  } catch {
    return urls;
  }

  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const forwardedHost = firstHeaderValue(req.headers['x-forwarded-host']);
  const directHost = firstHeaderValue(req.headers.host);

  const addCandidate = (candidate: string): void => {
    const normalized = normalizeHttpUrl(candidate);
    if (normalized) urls.add(normalized);
  };

  if (forwardedHost) {
    addCandidate(`${proto}://${forwardedHost}${pathname}${search}`);
  }
  if (directHost) {
    addCandidate(`${proto}://${directHost}${pathname}${search}`);
    if (proto === 'https') {
      addCandidate(`http://${directHost}${pathname}${search}`);
    }
  }
  if (publicUrl) {
    const trimmedBase = publicUrl.replace(/\/+$/, '');
    addCandidate(`${trimmedBase}${pathname}${search}`);
  }

  return urls;
}

/**
 * Verify a NIP-98 `Authorization: Nostr <base64(kind:27235)>` header against the incoming
 * HTTP request method, URL, clock skew (±120s default), and BIP-340 Schnorr signature.
 *
 * Allows headless Nostr scripts to call `/api/submissions/mine`, `/api/admin/*`, or `/mcp`
 * directly without browser cookies.
 */
export function verifyNip98Header(
  req: IncomingMessage,
  publicUrl: string | null = null,
  options?: { authSkewSeconds?: number; nowSeconds?: () => number },
): Nip98VerificationResult {
  const rawHeader = firstHeaderValue(req.headers.authorization);
  const match = /^Nostr\s+([A-Za-z0-9+/=_-]+)$/i.exec(rawHeader);
  if (!match) {
    return { ok: false, message: 'Malformed Nostr Authorization header.' };
  }

  let parsed: unknown;
  try {
    const normalizedB64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(normalizedB64, 'base64').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, message: 'Invalid base64 JSON in Nostr Authorization header.' };
  }

  if (!isValidNostrEventShape(parsed) || parsed.kind !== NIP98_HTTP_AUTH_KIND) {
    return {
      ok: false,
      message: 'NIP-98 authorization event must be a valid kind 27235 event.',
    };
  }

  const nowSec = (options?.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();
  const skew = options?.authSkewSeconds ?? DEFAULT_AUTH_SKEW_SECONDS;
  if (Math.abs(nowSec - parsed.created_at) > skew) {
    return {
      ok: false,
      message: `NIP-98 authorization event created_at is outside ±${skew}s window.`,
    };
  }

  const expectedMethod = (req.method ?? 'GET').toUpperCase();
  const methods = getTagValues(parsed, 'method').map((m) => m.trim().toUpperCase());
  if (!methods.includes(expectedMethod)) {
    return { ok: false, message: 'NIP-98 method tag does not match request method.' };
  }

  const expectedUrls = buildExpectedRequestUrls(req, publicUrl);
  const uTags = getTagValues(parsed, 'u')
    .map((u) => normalizeHttpUrl(u))
    .filter((u): u is string => u !== null);
  if (uTags.length === 0 || !uTags.some((u) => expectedUrls.has(u))) {
    return { ok: false, message: 'NIP-98 u tag does not match request URL.' };
  }

  if (!verifyEventSignature(parsed)) {
    return { ok: false, message: 'Invalid NIP-98 event id or Schnorr signature.' };
  }

  return { ok: true, pubkey: parsed.pubkey, event: parsed };
}

function loadOrCreateHmacSecret(db: DatabaseSync, configuredSecret?: string | null): Buffer {
  const trimmed = configuredSecret?.trim();
  if (trimmed && trimmed.length > 0) {
    return Buffer.from(trimmed, 'utf8');
  }

  const selectStmt = db.prepare('SELECT value FROM kv_meta WHERE key = ? LIMIT 1');
  const existing = selectStmt.get(SESSION_HMAC_KV_KEY) as { value: string } | undefined;
  if (existing && typeof existing.value === 'string' && existing.value.length > 0) {
    return Buffer.from(existing.value, 'hex');
  }

  const generatedHex = randomBytes(32).toString('hex');
  db.prepare('INSERT OR IGNORE INTO kv_meta (key, value) VALUES (?, ?)').run(
    SESSION_HMAC_KV_KEY,
    generatedHex,
  );
  const reloaded = selectStmt.get(SESSION_HMAC_KV_KEY) as { value: string } | undefined;
  return Buffer.from(reloaded?.value || generatedHex, 'hex');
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
 * Zero-password Nostr HTTP authentication & session manager (`scruple_mkt_session` cookie +
 * NIP-98 header + Scoped Bearer API keys + strictly gated local dev admin claim).
 */
export class AuthSessionService {
  private readonly db: DatabaseSync;
  private readonly apiKeys: ApiKeyService;
  private readonly getPolicy: () => ModerationPolicy;
  private readonly configuredEnvAdmins: Set<string>;
  private readonly hmacSecret: Buffer;
  private readonly publicUrl: string | null;
  private readonly nodeEnv: string;
  private readonly devMode: boolean;
  private readonly mcpEndpoint: string;
  private readonly challengeTtlSeconds: number;
  private readonly sessionTtlSeconds: number;
  private readonly authSkewSeconds: number;
  private readonly maxActiveChallenges: number;
  private readonly nowSeconds: () => number;
  private readonly challenges = new Map<string, ChallengeEntry>();

  constructor(options: AuthSessionServiceOptions) {
    this.db = options.db;
    this.apiKeys = options.apiKeys;
    this.getPolicy = options.getPolicy;
    this.configuredEnvAdmins = normalizePubkeySet(options.configuredAdminPubkeys);
    this.hmacSecret = loadOrCreateHmacSecret(options.db, options.sessionSecret);
    this.publicUrl = options.publicUrl ?? null;
    this.nodeEnv = options.nodeEnv.trim().toLowerCase();
    this.devMode = options.devMode;
    this.mcpEndpoint = options.mcpEndpoint ?? DEFAULT_MCP_ENDPOINT;
    this.challengeTtlSeconds = options.challengeTtlSeconds ?? DEFAULT_CHALLENGE_TTL_SECONDS;
    this.sessionTtlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.authSkewSeconds = options.authSkewSeconds ?? DEFAULT_AUTH_SKEW_SECONDS;
    this.maxActiveChallenges = options.maxActiveChallenges ?? DEFAULT_MAX_ACTIVE_CHALLENGES;
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  get isAdminConfigured(): boolean {
    return this.configuredEnvAdmins.size > 0;
  }

  get isDevMode(): boolean {
    return this.devMode;
  }

  get canClaimDevAdmin(): boolean {
    return (
      this.nodeEnv !== 'production' &&
      this.devMode &&
      this.configuredEnvAdmins.size === 0
    );
  }

  private getDevAdminPubkeys(): Set<string> {
    if (!this.canClaimDevAdmin) {
      return new Set<string>();
    }
    const row = this.db
      .prepare('SELECT value FROM kv_meta WHERE key = ? LIMIT 1')
      .get(DEV_ADMIN_PUBKEYS_KV_KEY) as { value: string } | undefined;
    if (!row || typeof row.value !== 'string') {
      return new Set<string>();
    }
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (!Array.isArray(parsed)) return new Set<string>();
      return normalizePubkeySet(parsed.filter((v): v is string => typeof v === 'string'));
    } catch {
      return new Set<string>();
    }
  }

  /**
   * Check whether a pubkey (hex or npub) currently holds marketplace admin privileges.
   * Uses `ADMIN_PUBKEYS`/`ADMIN_NPUBS`, plus `kv_meta['dev_admin_pubkeys']` ONLY when
   * `devMode === true && nodeEnv !== 'production' && configuredEnvAdmins.length === 0`.
   */
  isAdminPubkey(pubkey: string): boolean {
    const norm = normalizePubkey(pubkey);
    if (!norm) return false;
    if (this.configuredEnvAdmins.has(norm)) return true;
    if (this.canClaimDevAdmin) {
      return this.getDevAdminPubkeys().has(norm);
    }
    return false;
  }

  /**
   * Dev-only helper: add an authenticated Nostr pubkey to `kv_meta['dev_admin_pubkeys']`.
   * Throws if production or env admins are already configured.
   */
  claimDevAdmin(pubkey: string): void {
    if (!this.canClaimDevAdmin) {
      throw new Error(
        'Dev admin claim is disabled in production or when ADMIN_PUBKEYS/ADMIN_NPUBS is configured.',
      );
    }
    const norm = normalizePubkey(pubkey);
    if (!norm) {
      throw new Error('Invalid pubkey.');
    }
    const current = this.getDevAdminPubkeys();
    current.add(norm);
    this.db
      .prepare(
        `INSERT INTO kv_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(DEV_ADMIN_PUBKEYS_KV_KEY, JSON.stringify([...current]));
  }

  private pruneExpiredChallenges(nowSec: number): void {
    for (const [nonce, entry] of this.challenges.entries()) {
      if (entry.expiresAt <= nowSec) {
        this.challenges.delete(nonce);
      }
    }
  }

  issueChallenge(rawPubkey?: string | null): AuthChallengeDTO {
    let boundPubkey: string | null = null;
    if (rawPubkey !== undefined && rawPubkey !== null && rawPubkey.trim() !== '') {
      const norm = normalizePubkey(rawPubkey);
      if (!norm) {
        throw new Error('Invalid pubkey (expected 64-char hex or npub1...).');
      }
      boundPubkey = norm;
    }

    const nowSec = this.nowSeconds();
    this.pruneExpiredChallenges(nowSec);

    while (this.challenges.size >= this.maxActiveChallenges) {
      const oldestKey = this.challenges.keys().next().value;
      if (oldestKey === undefined) break;
      this.challenges.delete(oldestKey);
    }

    const challenge = randomBytes(32).toString('hex');
    const expiresAt = nowSec + this.challengeTtlSeconds;
    this.challenges.set(challenge, { pubkey: boundPubkey, expiresAt });
    return { challenge, expiresAt };
  }

  /**
   * Verify a signed `kind: 27235` challenge event, consume the challenge one-time nonce,
   * and return a freshly signed session token + session DTO.
   */
  verifyChallengeEvent(
    rawEvent: unknown,
  ):
    | { ok: true; pubkey: string; token: string; expiresAt: number; session: AuthSessionResponseDTO }
    | { ok: false; status: 400 | 401; error: string; message: string } {
    if (!isValidNostrEventShape(rawEvent)) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_event',
        message: 'Request body must include a valid Nostr event.',
      };
    }

    if (rawEvent.kind !== NIP98_HTTP_AUTH_KIND) {
      return {
        ok: false,
        status: 401,
        error: 'invalid_event_kind',
        message: `Auth event must be kind ${NIP98_HTTP_AUTH_KIND}.`,
      };
    }

    const nowSec = this.nowSeconds();
    if (Math.abs(nowSec - rawEvent.created_at) > this.authSkewSeconds) {
      return {
        ok: false,
        status: 401,
        error: 'expired_event',
        message: `Auth event created_at must be within ±${this.authSkewSeconds}s of server time.`,
      };
    }

    const methods = getTagValues(rawEvent, 'method').map((m) => m.trim().toUpperCase());
    if (methods.length > 0 && !methods.includes('POST')) {
      return {
        ok: false,
        status: 401,
        error: 'invalid_method_tag',
        message: 'Auth event method tag must be POST.',
      };
    }

    this.pruneExpiredChallenges(nowSec);
    const challengeTags = getTagValues(rawEvent, 'challenge');
    let matchedNonce: string | null = null;
    let matchedEntry: ChallengeEntry | null = null;
    for (const nonce of challengeTags) {
      const entry = this.challenges.get(nonce);
      if (entry !== undefined && entry.expiresAt > nowSec) {
        matchedNonce = nonce;
        matchedEntry = entry;
        break;
      }
    }

    if (!matchedNonce || !matchedEntry) {
      return {
        ok: false,
        status: 401,
        error: 'invalid_challenge',
        message: 'Missing, expired, or already-used authentication challenge.',
      };
    }

    if (matchedEntry.pubkey !== null && matchedEntry.pubkey !== rawEvent.pubkey) {
      return {
        ok: false,
        status: 401,
        error: 'pubkey_mismatch',
        message: 'Signed event pubkey does not match the pubkey issued this challenge.',
      };
    }

    if (!verifyEventSignature(rawEvent)) {
      return {
        ok: false,
        status: 401,
        error: 'invalid_signature',
        message: 'Invalid Nostr event id or Schnorr signature.',
      };
    }

    // Consume challenge strictly one-time AFTER cryptographic verification
    this.challenges.delete(matchedNonce);

    const expiresAt = nowSec + this.sessionTtlSeconds;
    const token = this.signSessionToken(rawEvent.pubkey, expiresAt);
    const session = this.buildNostrSessionDto(rawEvent.pubkey);
    return { ok: true, pubkey: rawEvent.pubkey, token, expiresAt, session };
  }

  signSessionToken(pubkey: string, expiresAt: number): string {
    const payload: SessionCookiePayload = { pubkey, exp: expiresAt };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = createHmac('sha256', this.hmacSecret)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sigB64}`;
  }

  verifySessionToken(token: string): SessionCookiePayload | null {
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
      return null;
    }
    const payloadB64 = token.slice(0, dotIdx);
    const sigB64 = token.slice(dotIdx + 1);
    if (!payloadB64 || !sigB64) return null;

    const expectedSigB64 = createHmac('sha256', this.hmacSecret)
      .update(payloadB64)
      .digest('base64url');
    if (!timingSafeStringEqual(sigB64, expectedSigB64)) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Partial<SessionCookiePayload>;
    if (typeof rec.pubkey !== 'string' || !LOWER_HEX_64_RE.test(rec.pubkey)) {
      return null;
    }
    if (typeof rec.exp !== 'number' || !Number.isSafeInteger(rec.exp)) {
      return null;
    }
    if (rec.exp <= this.nowSeconds()) {
      return null;
    }
    return { pubkey: rec.pubkey, exp: rec.exp };
  }

  buildSetSessionCookieHeader(token: string, req: IncomingMessage): string {
    const base = `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${this.sessionTtlSeconds}`;
    return isHttpsRequest(req) ? `${base}; Secure` : base;
  }

  buildClearSessionCookieHeader(req: IncomingMessage): string {
    const base = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
    return isHttpsRequest(req) ? `${base}; Secure` : base;
  }

  buildNostrSessionDto(pubkey: string): AuthSessionResponseDTO {
    const isAdmin = this.isAdminPubkey(pubkey);
    return {
      authenticated: true,
      pubkey,
      isAdmin,
      actorType: isAdmin ? 'admin' : 'user',
      actorId: pubkey,
      scopes: isAdmin ? [...API_KEY_SCOPES] : [],
      adminConfigured: this.isAdminConfigured,
      devMode: this.devMode,
      policy: this.getPolicy(),
      mcpEndpoint: this.mcpEndpoint,
    };
  }

  buildAnonymousSessionDto(): AuthSessionResponseDTO {
    return {
      authenticated: false,
      pubkey: null,
      isAdmin: false,
      actorType: 'none',
      actorId: null,
      scopes: [],
      adminConfigured: this.isAdminConfigured,
      devMode: this.devMode,
      policy: this.getPolicy(),
      mcpEndpoint: this.mcpEndpoint,
    };
  }

  /**
   * Inspect an incoming request across:
   * 1. `Authorization: Bearer <smk_...>` (or `MODERATION_API_KEY`)
   * 2. `Authorization: Nostr <base64(kind:27235)>` (NIP-98)
   * 3. `scruple_mkt_session` HMAC-SHA256 `HttpOnly` cookie
   */
  authenticateRequest(req: IncomingMessage): RequestAuthResult {
    const rawAuth = firstHeaderValue(req.headers.authorization);

    if (/^Bearer\s+/i.test(rawAuth)) {
      const apiKey = this.apiKeys.authenticateBearerToken(rawAuth);
      if (!apiKey) {
        return {
          ok: false,
          status: 401,
          error: 'invalid_api_key',
          message: 'Invalid or revoked Bearer API key.',
          hadCredentials: true,
        };
      }
      return {
        ok: true,
        method: 'bearer',
        pubkey: null,
        isAdmin: false,
        actorType: 'api_key',
        actorId: apiKey.actorId,
        scopes: apiKey.scopes,
        apiKey,
      };
    }

    if (/^Nostr\s+/i.test(rawAuth)) {
      const nip98 = verifyNip98Header(req, this.publicUrl, {
        authSkewSeconds: this.authSkewSeconds,
        nowSeconds: this.nowSeconds,
      });
      if (!nip98.ok) {
        return {
          ok: false,
          status: 401,
          error: 'invalid_nip98',
          message: nip98.message,
          hadCredentials: true,
        };
      }
      const isAdmin = this.isAdminPubkey(nip98.pubkey);
      return {
        ok: true,
        method: 'nip98',
        pubkey: nip98.pubkey,
        isAdmin,
        actorType: isAdmin ? 'admin' : 'user',
        actorId: nip98.pubkey,
        scopes: isAdmin ? [...API_KEY_SCOPES] : [],
      };
    }

    const cookieVal = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    if (cookieVal) {
      const verified = this.verifySessionToken(cookieVal);
      if (!verified) {
        return {
          ok: false,
          status: 401,
          error: 'invalid_session',
          message: 'Invalid or expired session cookie.',
          hadCredentials: true,
        };
      }
      const isAdmin = this.isAdminPubkey(verified.pubkey);
      return {
        ok: true,
        method: 'cookie',
        pubkey: verified.pubkey,
        isAdmin,
        actorType: isAdmin ? 'admin' : 'user',
        actorId: verified.pubkey,
        scopes: isAdmin ? [...API_KEY_SCOPES] : [],
      };
    }

    return {
      ok: false,
      status: 401,
      error: 'unauthorized',
      message: 'Authentication required.',
      hadCredentials: false,
    };
  }

  /** Build the public `GET /api/auth/session` response for any request (never throws on unauth). */
  inspectSession(req: IncomingMessage): AuthSessionResponseDTO {
    const auth = this.authenticateRequest(req);
    if (!auth.ok) {
      return this.buildAnonymousSessionDto();
    }
    if (auth.method === 'bearer') {
      return {
        authenticated: true,
        pubkey: null,
        isAdmin: false,
        actorType: 'api_key',
        actorId: auth.actorId,
        scopes: auth.scopes,
        adminConfigured: this.isAdminConfigured,
        devMode: this.devMode,
        policy: this.getPolicy(),
        mcpEndpoint: this.mcpEndpoint,
      };
    }
    return this.buildNostrSessionDto(auth.pubkey);
  }
}
