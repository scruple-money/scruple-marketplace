import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { promisify } from 'node:util';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  isValidMintUrl,
  normalizeMintUrl,
  parseMintInfoPayload,
  type MintInfoResponse,
} from '@scruple-marketplace/shared';

const dnsLookupAsync = promisify(dnsLookup);

export const DEFAULT_MINT_TIMEOUT_MS = 8_000;
export const DEFAULT_MINT_MAX_RESPONSE_BYTES = 1_048_576; // 1 MiB
export const DEFAULT_MINT_CACHE_TTL_MS = 5 * 60_000; // 5 minutes
export const DEFAULT_MINT_NEGATIVE_CACHE_TTL_MS = 15_000; // 15 seconds
export const DEFAULT_MINT_STALE_GRACE_MS = 60 * 60_000; // 1 hour
export const DEFAULT_MINT_MAX_CACHE_ENTRIES = 256;

export class MintUrlRejectedError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = 'invalid_mint_url', statusCode = 400) {
    super(message);
    this.name = 'MintUrlRejectedError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface MintResolverOptions {
  /** Allow `http://` / loopback (`localhost`, `127.0.0.1`, `::1`) mint URLs (dev/test only). */
  allowLoopback?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  cacheTtlMs?: number;
  negativeCacheTtlMs?: number;
  staleGraceMs?: number;
  maxCacheEntries?: number;
  /** Optional custom `fetch` implementation for tests. */
  fetchFn?: typeof fetch;
  /** Optional custom DNS lookup function for tests. */
  lookupFn?: (hostname: string) => Promise<LookupAddress[]>;
  nowMs?: () => number;
}

export interface MintResolver {
  resolveMintInfo(rawUrl: string): Promise<MintInfoResponse>;
  clearCache(): void;
}

interface CacheEntry {
  value: MintInfoResponse;
  expiresAt: number;
}

interface VerifiedHistoryEntry {
  info: MintInfoResponse;
  verifiedAt: number;
}

function unreachableResponse(url: string, error: string): MintInfoResponse {
  return {
    url,
    reachable: false,
    federationId: null,
    federationIdVerified: false,
    network: null,
    suiteId: null,
    status: null,
    migrationTargetFedId: null,
    custodyMode: null,
    threshold: null,
    guardiansTotal: null,
    guardians: [],
    guardianUrls: [],
    error,
  };
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

function isLoopbackHost(hostname: string): boolean {
  const bare = stripBrackets(hostname).toLowerCase();
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1';
}

function isBlockedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function parseIpv6Groups(rawIp: string): number[] | null {
  // Strip optional zone ID (e.g. %eth0)
  const ip = rawIp.split('%')[0]!.toLowerCase();
  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(tok);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Returns `true` when `ip` belongs to a loopback, private, link-local, CGNAT, multicast,
 * documentation, or otherwise non-globally-routable IPv4/IPv6 range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = stripBrackets(rawIp.trim()).split('%')[0]!;
  const family = isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    return octets ? isBlockedIpv4Octets(...octets) : true;
  }
  if (family === 6) {
    const g = parseIpv6Groups(ip);
    if (!g) return true;
    const isAllZero = g.every((v) => v === 0);
    if (isAllZero) return true; // ::/128
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) {
      return true; // ::1/128 loopback
    }
    // IPv4-mapped IPv6 ::ffff:0:0/96
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isBlockedIpv4Octets(
        (g[6]! >> 8) & 0xff,
        g[6]! & 0xff,
        (g[7]! >> 8) & 0xff,
        g[7]! & 0xff,
      );
    }
    // IPv4-translated ::ffff:0:0:0/96
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      return true;
    }
    // NAT64 well-known / local-use prefixes 64:ff9b::/96 and 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b && (g[2] === 0 || g[2] === 1)) return true;
    // Discard-only 100::/64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // Documentation 2001:db8::/32
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // Unique Local Addresses fc00::/7
    if ((g[0]! & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10
    if ((g[0]! & 0xffc0) === 0xfe80) return true;
    // Deprecated site-local fec0::/10
    if ((g[0]! & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((g[0]! & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

function validateAndNormalizeMintTarget(
  rawUrl: string,
  allowLoopback: boolean,
): { normalizedUrl: string; parsedUrl: URL } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new MintUrlRejectedError('Query parameter "url" is required.');
  }
  const trimmed = rawUrl.trim();
  if (!isValidMintUrl(trimmed)) {
    throw new MintUrlRejectedError(
      'Mint URL must be a valid https:// URL (or http://localhost in development).',
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new MintUrlRejectedError('Malformed mint URL.');
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new MintUrlRejectedError('Mint URL must not contain embedded credentials.');
  }
  if (parsedUrl.search || parsedUrl.hash) {
    throw new MintUrlRejectedError('Mint base URL must not contain query parameters or fragments.');
  }

  const bareHost = stripBrackets(parsedUrl.hostname).toLowerCase();
  if (!bareHost) {
    throw new MintUrlRejectedError('Mint URL must include a valid hostname.');
  }

  if (parsedUrl.protocol === 'http:') {
    if (!allowLoopback || !isLoopbackHost(bareHost)) {
      throw new MintUrlRejectedError('Only https:// mint URLs are permitted.');
    }
  } else if (parsedUrl.protocol !== 'https:') {
    throw new MintUrlRejectedError('Only https:// mint URLs are permitted.');
  }

  if (!allowLoopback) {
    if (
      bareHost === 'localhost' ||
      bareHost.endsWith('.localhost') ||
      bareHost.endsWith('.local') ||
      bareHost.endsWith('.internal')
    ) {
      throw new MintUrlRejectedError('Private or local mint hostnames are not permitted.');
    }
    if (isIP(bareHost) !== 0 && isBlockedIpAddress(bareHost)) {
      throw new MintUrlRejectedError('Private or non-routable mint IP addresses are not permitted.');
    }
  }

  const normalizedUrl = normalizeMintUrl(trimmed);
  return { normalizedUrl, parsedUrl };
}

/**
 * Strictly read-only, non-custodial, SSRF-hardened SIP-0002 mint federation metadata resolver.
 *
 * Queries `GET <mintUrl>/v1/info`, cryptographically recomputes and verifies `federation_id`
 * per SIP-0002 v1.1 §5.1, caches verified results by queried URL (never allowing untrusted
 * mints to poison another URL's cache entry), and falls back to previously-verified peer
 * guardians if a single guardian is temporarily offline during cache refresh.
 */
export class ScrupleMintResolver implements MintResolver {
  private readonly allowLoopback: boolean;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly cacheTtlMs: number;
  private readonly negativeCacheTtlMs: number;
  private readonly staleGraceMs: number;
  private readonly maxCacheEntries: number;
  private readonly fetchFn?: typeof fetch;
  private readonly lookupFn: (hostname: string) => Promise<LookupAddress[]>;
  private readonly nowMs: () => number;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly verifiedHistory = new Map<string, VerifiedHistoryEntry>();
  private readonly inFlight = new Map<string, Promise<MintInfoResponse>>();

  constructor(options: MintResolverOptions = {}) {
    this.allowLoopback = options.allowLoopback ?? false;
    this.timeoutMs = Math.max(500, options.timeoutMs ?? DEFAULT_MINT_TIMEOUT_MS);
    this.maxResponseBytes = Math.max(
      4096,
      options.maxResponseBytes ?? DEFAULT_MINT_MAX_RESPONSE_BYTES,
    );
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_MINT_CACHE_TTL_MS);
    this.negativeCacheTtlMs = Math.max(
      0,
      options.negativeCacheTtlMs ?? DEFAULT_MINT_NEGATIVE_CACHE_TTL_MS,
    );
    this.staleGraceMs = Math.max(0, options.staleGraceMs ?? DEFAULT_MINT_STALE_GRACE_MS);
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MINT_MAX_CACHE_ENTRIES);
    this.fetchFn = options.fetchFn;
    this.lookupFn =
      options.lookupFn ??
      (async (hostname: string) => dnsLookupAsync(hostname, { all: true, verbatim: true }));
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  clearCache(): void {
    this.cache.clear();
    this.verifiedHistory.clear();
  }

  async resolveMintInfo(rawUrl: string): Promise<MintInfoResponse> {
    const { normalizedUrl, parsedUrl } = validateAndNormalizeMintTarget(rawUrl, this.allowLoopback);

    const cached = this.getCached(normalizedUrl);
    if (cached) {
      return structuredClone(cached);
    }

    const existingFlight = this.inFlight.get(normalizedUrl);
    if (existingFlight) {
      return structuredClone(await existingFlight);
    }

    const promise = this.resolveFresh(normalizedUrl, parsedUrl).finally(() => {
      this.inFlight.delete(normalizedUrl);
    });
    this.inFlight.set(normalizedUrl, promise);
    return structuredClone(await promise);
  }

  private async resolveFresh(
    normalizedUrl: string,
    parsedUrl: URL,
  ): Promise<MintInfoResponse> {
    let directError = 'Unable to reach mint gateway.';

    try {
      const directInfo = await this.fetchAndVerifySingle(normalizedUrl, parsedUrl);
      this.setCached(normalizedUrl, directInfo, this.cacheTtlMs);
      this.recordVerifiedHistory(normalizedUrl, directInfo);
      return directInfo;
    } catch (err) {
      if (err instanceof MintUrlRejectedError) {
        throw err;
      }
      directError = err instanceof Error ? err.message : String(err);
    }

    // If this exact URL was previously directly verified to belong to federation F with peer
    // guardians G, try refreshing via peer guardians of F (verifying the peer still hashes to
    // the exact same F and still lists this guardian URL). Never trust an unrelated URL!
    const prior = this.verifiedHistory.get(normalizedUrl);
    if (prior && prior.info.federationId) {
      const peerUrls = prior.info.guardianUrls.filter((u) => u !== normalizedUrl).slice(0, 3);
      for (const peerUrl of peerUrls) {
        try {
          const peerTarget = validateAndNormalizeMintTarget(peerUrl, this.allowLoopback);
          const peerInfo = await this.fetchAndVerifySingle(
            peerTarget.normalizedUrl,
            peerTarget.parsedUrl,
          );
          if (
            peerInfo.federationId === prior.info.federationId &&
            peerInfo.guardianUrls.includes(normalizedUrl)
          ) {
            const refreshed: MintInfoResponse = {
              ...peerInfo,
              url: normalizedUrl,
            };
            this.setCached(normalizedUrl, refreshed, this.cacheTtlMs);
            this.recordVerifiedHistory(normalizedUrl, refreshed);
            return refreshed;
          }
        } catch {
          // Try next peer guardian
        }
      }

      // Serve last directly-verified record during brief outages within stale grace window.
      if (this.nowMs() - prior.verifiedAt <= this.staleGraceMs) {
        this.setCached(normalizedUrl, prior.info, this.negativeCacheTtlMs);
        return prior.info;
      }
    }

    const failed = unreachableResponse(normalizedUrl, directError);
    this.setCached(normalizedUrl, failed, this.negativeCacheTtlMs);
    return failed;
  }

  private async resolveValidatedAddress(parsedUrl: URL): Promise<LookupAddress | null> {
    const bareHost = stripBrackets(parsedUrl.hostname).toLowerCase();
    const literalFamily = isIP(bareHost);
    if (literalFamily === 4 || literalFamily === 6) {
      if (!this.allowLoopback && isBlockedIpAddress(bareHost)) {
        throw new MintUrlRejectedError('Private or non-routable mint IP addresses are not permitted.');
      }
      return { address: bareHost, family: literalFamily };
    }

    let records: LookupAddress[];
    try {
      records = await this.lookupFn(bareHost);
    } catch (err) {
      throw new Error(
        `DNS resolution failed for ${bareHost}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error(`DNS resolution returned no addresses for ${bareHost}.`);
    }

    if (!this.allowLoopback) {
      for (const rec of records) {
        if (isBlockedIpAddress(rec.address)) {
          throw new MintUrlRejectedError(
            `Mint hostname "${bareHost}" resolved to a blocked non-public IP address.`,
          );
        }
      }
    }

    return records[0]!;
  }

  private async fetchAndVerifySingle(
    normalizedUrl: string,
    parsedUrl: URL,
  ): Promise<MintInfoResponse> {
    const infoEndpoint = `${normalizedUrl}/v1/info`;

    const rawText = this.fetchFn
      ? await this.fetchWithInjectedFetch(infoEndpoint, parsedUrl)
      : await this.fetchWithPinnedSocket(parsedUrl);

    let json: unknown;
    try {
      json = JSON.parse(rawText);
    } catch {
      throw new Error(`Mint ${normalizedUrl}/v1/info returned invalid JSON.`);
    }

    const parsed = parseMintInfoPayload(json, normalizedUrl);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    return parsed.info;
  }

  private async fetchWithInjectedFetch(infoEndpoint: string, parsedUrl: URL): Promise<string> {
    if (!this.allowLoopback) {
      await this.resolveValidatedAddress(parsedUrl);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn!(infoEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Mint ${infoEndpoint} attempted an HTTP ${res.status} redirect.`);
      }
      if (!res.ok) {
        throw new Error(`Mint ${infoEndpoint} responded with HTTP ${res.status}.`);
      }

      if (!res.body) {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > this.maxResponseBytes) {
          throw new Error(`Mint ${infoEndpoint} response exceeded ${this.maxResponseBytes} bytes.`);
        }
        return text;
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > this.maxResponseBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Mint ${infoEndpoint} response exceeded ${this.maxResponseBytes} bytes.`);
          }
          chunks.push(value);
        }
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchWithPinnedSocket(parsedUrl: URL): Promise<string> {
    const pinned = await this.resolveValidatedAddress(parsedUrl);
    if (!pinned) {
      throw new Error(`Could not resolve IP address for ${parsedUrl.hostname}.`);
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const requester = isHttps ? httpsRequest : httpRequest;
    const basePath = parsedUrl.pathname.replace(/\/+$/, '');
    const reqPath = `${basePath}/v1/info`;
    const bareHost = stripBrackets(parsedUrl.hostname);

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const done = (err: Error | null, body?: string) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(body ?? '');
      };

      const req = requester(
        {
          protocol: parsedUrl.protocol,
          hostname: bareHost,
          port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
          path: reqPath,
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Host: parsedUrl.host,
          },
          timeout: this.timeoutMs,
          ...(isHttps ? { servername: isIP(bareHost) === 0 ? bareHost : undefined } : {}),
          lookup: (_host, opts, callback) => {
            if (typeof opts === 'object' && opts !== null && opts.all) {
              callback(null, [{ address: pinned.address, family: pinned.family }]);
            } else {
              callback(null, pinned.address, pinned.family);
            }
          },
        },
        (res) => {
          const statusCode = res.statusCode ?? 0;
          if (statusCode >= 300 && statusCode < 400) {
            res.resume();
            done(new Error(`Mint ${parsedUrl.origin}${reqPath} attempted an HTTP ${statusCode} redirect.`));
            return;
          }
          if (statusCode < 200 || statusCode >= 300) {
            res.resume();
            done(new Error(`Mint ${parsedUrl.origin}${reqPath} responded with HTTP ${statusCode}.`));
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on('data', (chunk: Buffer) => {
            totalBytes += chunk.byteLength;
            if (totalBytes > this.maxResponseBytes) {
              req.destroy();
              done(
                new Error(
                  `Mint ${parsedUrl.origin}${reqPath} response exceeded ${this.maxResponseBytes} bytes.`,
                ),
              );
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            done(null, Buffer.concat(chunks).toString('utf8'));
          });
          res.on('error', (err) => {
            done(err instanceof Error ? err : new Error(String(err)));
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        done(new Error(`Mint request to ${parsedUrl.origin}${reqPath} timed out after ${this.timeoutMs}ms.`));
      });
      req.on('error', (err) => {
        done(err instanceof Error ? err : new Error(String(err)));
      });
      req.end();
    });
  }

  private getCached(key: string): MintInfoResponse | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (this.nowMs() >= entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  private setCached(key: string, value: MintInfoResponse, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      value: structuredClone(value),
      expiresAt: this.nowMs() + ttlMs,
    });
  }

  private recordVerifiedHistory(key: string, info: MintInfoResponse): void {
    if (this.verifiedHistory.has(key)) {
      this.verifiedHistory.delete(key);
    } else if (this.verifiedHistory.size >= this.maxCacheEntries) {
      const oldestKey = this.verifiedHistory.keys().next().value;
      if (oldestKey !== undefined) this.verifiedHistory.delete(oldestKey);
    }
    this.verifiedHistory.set(key, {
      info: structuredClone(info),
      verifiedAt: this.nowMs(),
    });
  }
}

export function createMintResolver(options: MintResolverOptions = {}): MintResolver {
  return new ScrupleMintResolver(options);
}
