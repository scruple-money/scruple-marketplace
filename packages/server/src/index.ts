import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createBlossomModule,
  type BlossomModule,
  type BlossomModuleConfig,
} from '@scruple-marketplace/blossom';
import {
  createRelayModule,
  type RelayModule,
  type RelayModuleConfig,
} from '@scruple-marketplace/relay';
import {
  DEFAULT_DM_DISCOVERY_RELAYS,
  DEFAULT_MAINNET_ECASH_MINTS,
  DEFAULT_MODERATION_POLICY,
  DEFAULT_PROFILE_RELAYS,
  DUST_FLOOR_GRAINS_NUMBER,
  GRAINS_PER_XSL_NUMBER,
  MARKETPLACE_CATEGORIES,
  normalizeNetwork,
  normalizePubkey,
  normalizeRelayUrl,
  type AppConfigResponse,
  type HttpHandler,
  type ModerationPolicy,
  type ScrupleNetwork,
} from '@scruple-marketplace/shared';
import { openDatabase, type DatabaseSync } from '@scruple-marketplace/shared/db';
import { createAdminRouter } from './admin-router.js';
import { ApiKeyService } from './api-keys.js';
import { createApiRouter } from './api-router.js';
import { AuthSessionService } from './auth-session.js';
import {
  createChainVerifier,
  resolveChainBackendMode,
  type ChainVerifier,
  type ChainVerifierOptions,
} from './chain-verifier.js';
import { createMcpHandler, MCP_MOUNT_PATH } from './mcp-server.js';
import {
  createMintResolver,
  type MintResolver,
  type MintResolverOptions,
} from './mint-resolver.js';
import { ModerationService } from './moderation-service.js';
import { injectDynamicOgMeta } from './og-meta.js';
import { createSeoRouter } from './seo-routes.js';

export { createAdminRouter, type AdminRouterOptions } from './admin-router.js';
export {
  API_KEY_TOKEN_PREFIX,
  ApiKeyService,
  ENV_MODERATION_API_KEY_ACTOR_ID,
  extractBearerToken,
  hasRequiredScope,
  type ApiKeyServiceOptions,
  type AuthenticatedApiKey,
  type CreateApiKeyInput,
} from './api-keys.js';
export { createApiRouter, type ApiRouterOptions } from './api-router.js';
export {
  AuthSessionService,
  DEFAULT_AUTH_SKEW_SECONDS,
  DEFAULT_CHALLENGE_TTL_SECONDS,
  DEFAULT_MAX_ACTIVE_CHALLENGES,
  DEFAULT_MCP_ENDPOINT,
  DEFAULT_SESSION_TTL_SECONDS,
  DEV_ADMIN_PUBKEYS_KV_KEY,
  NIP98_HTTP_AUTH_KIND,
  SESSION_COOKIE_NAME,
  SESSION_HMAC_KV_KEY,
  parseCookieHeader,
  verifyNip98Header,
  type AuthChallengeDTO,
  type AuthSessionResponseDTO,
  type AuthSessionServiceOptions,
  type Nip98VerificationResult,
  type RequestAuthResult,
} from './auth-session.js';
export {
  ChainUpstreamError,
  ScrupleChainVerifier,
  createChainVerifier,
  defaultExplorerUrl,
  resolveChainBackendMode,
  type ChainBackendMode,
  type ChainHealthInfo,
  type ChainVerifier,
  type ChainVerifierOptions,
  type MockTxInput,
  type MockTxOutputInput,
} from './chain-verifier.js';
export {
  BodyReadError,
  buildCorsHeaders,
  firstHeaderValue,
  isHttpsRequest,
  readJsonBody,
  readRawBody,
  sendApiError,
  sendJson,
} from './cors.js';
export {
  MCP_MOUNT_PATH,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_TOOL_DEFINITIONS,
  createMcpHandler,
  type McpServerOptions,
} from './mcp-server.js';
export {
  DEFAULT_MINT_CACHE_TTL_MS,
  DEFAULT_MINT_MAX_CACHE_ENTRIES,
  DEFAULT_MINT_MAX_RESPONSE_BYTES,
  DEFAULT_MINT_NEGATIVE_CACHE_TTL_MS,
  DEFAULT_MINT_STALE_GRACE_MS,
  DEFAULT_MINT_TIMEOUT_MS,
  MintUrlRejectedError,
  ScrupleMintResolver,
  createMintResolver,
  isBlockedIpAddress,
  type MintResolver,
  type MintResolverOptions,
} from './mint-resolver.js';
export {
  ModerationService,
  ModerationValidationError,
  type BanPubkeyResult,
  type DeleteBlobResult,
  type EventInspectionResult,
  type EventTransitionResult,
  type ModerationActor,
  type ModerationServiceOptions,
  type UnbanPubkeyResult,
  type UpdatePolicyResult,
} from './moderation-service.js';
export {
  DEFAULT_PUBLIC_ORIGIN,
  SEO_JSONLD_SCRIPT_ID,
  SITE_NAME,
  injectDynamicOgMeta,
  resolveDynamicOgMetadata,
  type OgMetadata,
} from './og-meta.js';
export {
  buildRobotsTxt,
  buildSitemapXml,
  createSeoRouter,
  type SeoRouterOptions,
} from './seo-routes.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const DEFAULT_BLOSSOM_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB

function parseCommaList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseIntOrDefault(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

function parseBooleanFlag(raw: string | undefined): boolean | null {
  if (raw === undefined) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return null;
}

function normalizePubkeyList(items: readonly string[]): string[] {
  const set = new Set<string>();
  for (const item of items) {
    const pk = normalizePubkey(item);
    if (pk) set.add(pk);
  }
  return [...set];
}

function normalizeMountPath(raw?: string): string {
  const value = (raw ?? '/media').trim() || '/media';
  const withSlash = value.startsWith('/') ? value : `/${value}`;
  const trimmed = withSlash.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function normalizePublicOrigin(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

function normalizeBlossomPublicBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function defaultClientDistDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '../../client/dist');
}

function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  return raw.split(',')[0]?.trim() ?? '';
}

function resolveRequestPublicOrigin(
  req: IncomingMessage,
  configuredPublicUrl: string | null,
  fallbackOrigin: string,
): string {
  if (configuredPublicUrl) {
    return configuredPublicUrl;
  }

  const forwardedProto = firstHeaderValue(req.headers['x-forwarded-proto']).toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'http';

  const rawHost =
    firstHeaderValue(req.headers['x-forwarded-host']) || firstHeaderValue(req.headers.host);
  if (rawHost && /^[a-zA-Z0-9.\-:\[\]]+$/.test(rawHost)) {
    const candidate = normalizePublicOrigin(`${proto}://${rawHost}`);
    if (candidate) return candidate;
  }

  return fallbackOrigin;
}

function buildAllowedRelayUrls(params: {
  relayPublicUrl: string;
  port: number;
  nodeEnv: string;
  extraUrls: readonly string[];
}): string[] {
  const set = new Set<string>();
  const add = (raw: string): void => {
    const normalized = normalizeRelayUrl(raw);
    if (normalized) set.add(normalized);
  };

  add(params.relayPublicUrl);
  const normPublic = normalizeRelayUrl(params.relayPublicUrl);
  if (normPublic) {
    if (normPublic.endsWith('/ws')) {
      add(normPublic.slice(0, -3));
    } else {
      add(`${normPublic}/ws`);
    }
  }

  add(`ws://localhost:${params.port}`);
  add(`ws://localhost:${params.port}/ws`);
  add(`ws://127.0.0.1:${params.port}`);
  add(`ws://127.0.0.1:${params.port}/ws`);

  if (params.nodeEnv !== 'production') {
    add('ws://localhost:5173');
    add('ws://localhost:5173/ws');
    add('ws://127.0.0.1:5173');
    add('ws://127.0.0.1:5173/ws');
  }

  for (const u of params.extraUrls) {
    add(u);
  }

  return [...set];
}

function createStaticSpaHandler(
  clientDistDir: string,
  options: {
    publicUrl: string | null;
    fallbackOrigin: string;
    db: DatabaseSync;
  },
): HttpHandler {
  const distRoot = resolve(clientDistDir);
  const indexHtmlPath = resolve(distRoot, 'index.html');

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found', message: 'Route not found.' }));
      return true;
    }

    let pathname = '/';
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'bad_request', message: 'Malformed request URL.' }));
      return true;
    }

    if (pathname.startsWith('/api/')) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found', message: 'API route not found.' }));
      return true;
    }

    if (!existsSync(indexHtmlPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(
          JSON.stringify({
            error: 'client_not_built',
            message:
              'Scruple Marketplace web client is not built yet. Run `npm run build --workspace=@scruple-marketplace/client` or start the Vite dev server.',
          }),
        );
      }
      return true;
    }

    const relative = pathname.replace(/^\/+/, '');
    const candidate = relative ? resolve(distRoot, relative) : indexHtmlPath;

    // Prevent path traversal outside distRoot
    if (candidate !== distRoot && !candidate.startsWith(`${distRoot}${sep}`)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'forbidden', message: 'Forbidden path.' }));
      return true;
    }

    let fileToServe: string | null = null;
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      fileToServe = candidate;
    } else if (!extname(pathname)) {
      // SPA history fallback for client-side routes (/listing/:pubkey/:slug, /merchant/:pubkey, /orders, /sell, /messages)
      fileToServe = indexHtmlPath;
    }

    if (!fileToServe) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found', message: 'Static asset not found.' }));
      return true;
    }

    const ext = extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const isHashedAsset =
      fileToServe.startsWith(`${resolve(distRoot, 'assets')}${sep}`) && ext !== '.html';
    const cacheControl = isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache';

    let body: Buffer;
    if (fileToServe === indexHtmlPath) {
      const rawHtml = await readFile(fileToServe, 'utf8');
      const publicOrigin = resolveRequestPublicOrigin(
        req,
        options.publicUrl,
        options.fallbackOrigin,
      );
      body = Buffer.from(
        injectDynamicOgMeta(rawHtml, pathname, publicOrigin, options.db),
        'utf8',
      );
    } else {
      body = await readFile(fileToServe);
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(body.byteLength),
      'Cache-Control': cacheControl,
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(body);
    }
    return true;
  };
}

export interface MarketplaceServerOptions {
  env?: Record<string, string | undefined>;
  host?: string;
  port?: number;
  dbPath?: string;
  db?: DatabaseSync;
  publicUrl?: string;
  relayPublicUrl?: string;
  additionalAllowedRelayUrls?: readonly string[];
  clientDistDir?: string;
  chainVerifier?: ChainVerifier;
  chainOptions?: ChainVerifierOptions;
  mintResolver?: MintResolver;
  mintOptions?: MintResolverOptions;
  relayOptions?: Partial<Omit<RelayModuleConfig, 'db' | 'relayPublicUrl'>>;
  blossomOptions?: Partial<Omit<BlossomModuleConfig, 'db'>>;
}

export interface MarketplaceServerInstance {
  httpServer: HttpServer;
  db: DatabaseSync;
  relay: RelayModule;
  blossom: BlossomModule;
  chainVerifier: ChainVerifier;
  mintResolver: MintResolver;
  apiKeys: ApiKeyService;
  authSession: AuthSessionService;
  moderation: ModerationService;
  config: AppConfigResponse;
  host: string;
  port: number;
  httpUrl: string;
  relayUrl: string;
  allowedRelayUrls: string[];
  close: () => Promise<void>;
}

/**
 * Create and start the unified Scruple Marketplace server:
 * - NIP-11 relay metadata (`Accept: application/nostr+json` on `/` and `/ws`)
 * - Nostr WebSocket relay (`/` and `/ws`) with public reads, NIP-42 writes, NIP-50 FTS5, strict `kind: 1059` isolation
 * - Read-only, non-custodial HTTP API (`/api/*`)
 * - Blossom media server (`/media/*`, BUD-01/02/11/12)
 * - Built SPA client static files with dynamic Open Graph `<meta>` injection
 */
export async function createMarketplaceServer(
  options: MarketplaceServerOptions = {},
): Promise<MarketplaceServerInstance> {
  const env = options.env ?? process.env;
  const nodeEnv = (env.NODE_ENV ?? 'development').trim().toLowerCase();
  const host = options.host ?? env.HOST?.trim() ?? '127.0.0.1';
  const requestedPort = options.port ?? parseIntOrDefault(env.PORT, 3001);
  const dbPath =
    options.dbPath ?? env.DATABASE_PATH?.trim() ?? './data/scruple-marketplace.sqlite';
  const clientDistDir =
    options.clientDistDir ?? env.CLIENT_DIST_DIR?.trim() ?? defaultClientDistDir();
  const corsOrigin = env.CORS_ORIGIN?.trim() || '*';

  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(dbPath);

  let activeRequestHandler: (req: IncomingMessage, res: ServerResponse) => Promise<void> = async (
    _req,
    res,
  ) => {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'starting', message: 'Server is starting.' }));
  };

  let activeUpgradeHandler: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean = () =>
    false;

  const httpServer = createServer((req, res) => {
    void activeRequestHandler(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: 'internal_error',
            message: err instanceof Error ? err.message : 'Internal server error',
          }),
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const handled = activeUpgradeHandler(req, socket, head);
    if (!handled) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  // Bind first so ephemeral port (`port: 0`) resolves before building public URLs
  await new Promise<void>((resolveListen, rejectListen) => {
    httpServer.once('error', rejectListen);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = httpServer.address() as AddressInfo;
  const boundPort = addr.port;
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  const httpUrl = `http://${displayHost}:${boundPort}`;
  const configuredPublicUrl = normalizePublicOrigin(options.publicUrl ?? env.PUBLIC_URL);

  const envRelayPublicUrl = env.RELAY_PUBLIC_URL?.trim();
  const relayPublicUrl =
    options.relayPublicUrl ??
    (envRelayPublicUrl && envRelayPublicUrl.length > 0
      ? envRelayPublicUrl
      : `ws://localhost:${boundPort}/ws`);

  const allowedRelayUrls = buildAllowedRelayUrls({
    relayPublicUrl,
    port: boundPort,
    nodeEnv,
    extraUrls: [
      ...parseCommaList(env.RELAY_ADDITIONAL_URLS),
      ...(options.additionalAllowedRelayUrls ?? []),
    ],
  });

  const scrupleNetwork: ScrupleNetwork =
    options.chainOptions?.network ??
    normalizeNetwork(env.SCRUPLE_NETWORK) ??
    'mainnet';

  const chainMode =
    options.chainOptions?.mode ?? resolveChainBackendMode(env.SCRUPLE_CHAIN_BACKEND);

  const chainVerifier =
    options.chainVerifier ??
    createChainVerifier({
      mode: chainMode,
      network: scrupleNetwork,
      explorerUrl: env.SCRUPLE_EXPLORER_URL,
      rpcUrl: env.SCRUPLE_RPC_URL,
      rpcCookie: env.SCRUPLE_COOKIE,
      rpcCookieFile: env.SCRUPLE_COOKIE_FILE,
      rpcDataDir: env.SCRUPLE_DATA_DIR,
      ...options.chainOptions,
    });

  const mintResolver =
    options.mintResolver ??
    createMintResolver({
      allowLoopback: nodeEnv !== 'production',
      ...options.mintOptions,
    });

  const requireNip70 =
    options.relayOptions?.requireNip70 ?? (parseBooleanFlag(env.REQUIRE_NIP70) ?? false);
  const writeAllowlistPubkeys = normalizePubkeyList([
    ...(options.relayOptions?.writeAllowlistPubkeys ?? []),
    ...parseCommaList(env.WRITE_ALLOWLIST_PUBKEYS),
  ]);
  const blockedPubkeys = normalizePubkeyList([
    ...(options.relayOptions?.blockedPubkeys ?? []),
    ...parseCommaList(env.BLOCKED_PUBKEYS),
  ]);
  const configuredAdminPubkeys = normalizePubkeyList([
    ...(options.relayOptions?.adminPubkeys ?? []),
    ...parseCommaList(env.ADMIN_PUBKEYS),
    ...parseCommaList(env.ADMIN_NPUBS),
  ]);
  const defaultModerationPolicy: ModerationPolicy = {
    listingsRequireApproval:
      options.relayOptions?.defaultModerationPolicy?.listingsRequireApproval ??
      parseBooleanFlag(env.LISTINGS_REQUIRE_APPROVAL) ??
      DEFAULT_MODERATION_POLICY.listingsRequireApproval,
    stallsRequireApproval:
      options.relayOptions?.defaultModerationPolicy?.stallsRequireApproval ??
      parseBooleanFlag(env.STALLS_REQUIRE_APPROVAL) ??
      DEFAULT_MODERATION_POLICY.stallsRequireApproval,
    reviewsRequireApproval:
      options.relayOptions?.defaultModerationPolicy?.reviewsRequireApproval ??
      parseBooleanFlag(env.REVIEWS_REQUIRE_APPROVAL) ??
      DEFAULT_MODERATION_POLICY.reviewsRequireApproval,
  };
  const rateLimitPerMin =
    options.relayOptions?.rateLimitPerMin ??
    parseIntOrDefault(env.RELAY_RATE_LIMIT_PER_MIN, 60);
  const authWindowSeconds =
    options.relayOptions?.authWindowSeconds ??
    parseIntOrDefault(env.AUTH_WINDOW_SECONDS, 600);

  const blossomEnabled =
    options.blossomOptions?.enabled ?? (parseBooleanFlag(env.BLOSSOM_ENABLED) ?? true);
  const blossomMountPath = normalizeMountPath(
    options.blossomOptions?.mountPath ?? env.BLOSSOM_MOUNT_PATH ?? env.BLOSSOM_PATH,
  );
  const blossomStorageDir =
    options.blossomOptions?.storageDir ??
    (env.BLOSSOM_STORAGE_DIR?.trim() || './data/blossom');
  const blossomMaxUploadBytes = Math.max(
    1,
    options.blossomOptions?.maxUploadBytes ??
      parseIntOrDefault(env.BLOSSOM_MAX_UPLOAD_BYTES, DEFAULT_BLOSSOM_MAX_BYTES),
  );
  const envBlossomMimes = parseCommaList(env.BLOSSOM_ALLOWED_MIME_TYPES);
  const blossomAllowedMimeTypes =
    options.blossomOptions?.allowedMimeTypes ??
    (envBlossomMimes.length > 0 ? envBlossomMimes : undefined);
  const blossomAdminPubkeys = normalizePubkeyList([
    ...(options.blossomOptions?.adminPubkeys ?? []),
    ...parseCommaList(env.BLOSSOM_ADMIN_PUBKEYS),
    ...configuredAdminPubkeys,
  ]);

  const blossomConfiguredBase = normalizeBlossomPublicBase(
    options.blossomOptions?.publicUrl ?? env.BLOSSOM_PUBLIC_URL?.trim() ?? '',
  );

  const blossomUrlForConfig = blossomEnabled
    ? blossomConfiguredBase.length > 0
      ? blossomConfiguredBase
      : configuredPublicUrl
        ? `${configuredPublicUrl}${blossomMountPath === '/' ? '' : blossomMountPath}`
        : blossomMountPath
    : '';

  const blossomAbsolutePublicUrl = blossomEnabled
    ? blossomConfiguredBase.length > 0
      ? /^https?:\/\//i.test(blossomConfiguredBase)
        ? blossomConfiguredBase
        : `${configuredPublicUrl ?? httpUrl}${blossomConfiguredBase}`
      : `${configuredPublicUrl ?? httpUrl}${blossomMountPath === '/' ? '' : blossomMountPath}`
    : undefined;

  const relay = createRelayModule({
    ...options.relayOptions,
    relayPublicUrl,
    additionalAllowedRelayUrls: allowedRelayUrls,
    db,
    requireNip70,
    writeAllowlistPubkeys,
    blockedPubkeys,
    adminPubkeys: configuredAdminPubkeys,
    defaultModerationPolicy,
    rateLimitPerMin,
    authWindowSeconds,
    wsPaths: options.relayOptions?.wsPaths ?? ['/', '/ws'],
    relayName: options.relayOptions?.relayName ?? (env.RELAY_NAME?.trim() || 'Scruple Marketplace'),
    relayDescription:
      options.relayOptions?.relayDescription ??
      (env.RELAY_DESCRIPTION?.trim() ||
        'Peer-to-peer marketplace for physical goods, digital products, and fixed-price services paid directly in Scruple eCash (XSL).'),
    relayPubkey: options.relayOptions?.relayPubkey ?? (env.RELAY_PUBKEY?.trim() || undefined),
    relayContact: options.relayOptions?.relayContact ?? (env.RELAY_CONTACT?.trim() || undefined),
    publicUrl: configuredPublicUrl ?? httpUrl,
    blossomUrl: blossomAbsolutePublicUrl,
  });

  const blossom = createBlossomModule({
    db,
    storageDir: blossomStorageDir,
    mountPath: blossomMountPath,
    publicUrl: blossomAbsolutePublicUrl,
    maxUploadBytes: blossomMaxUploadBytes,
    allowedMimeTypes: blossomAllowedMimeTypes,
    writeAllowlistPubkeys: options.blossomOptions?.writeAllowlistPubkeys ?? writeAllowlistPubkeys,
    blockedPubkeys: options.blossomOptions?.blockedPubkeys ?? blockedPubkeys,
    adminPubkeys: blossomAdminPubkeys,
    enabled: blossomEnabled,
  });

  const envEcashMints = parseCommaList(env.DEFAULT_ECASH_MINTS);
  const defaultEcashMints =
    envEcashMints.length > 0 ? envEcashMints : [...DEFAULT_MAINNET_ECASH_MINTS];

  const envProfileRelays = parseCommaList(env.PROFILE_RELAYS);
  const profileRelays =
    envProfileRelays.length > 0 ? envProfileRelays : [...DEFAULT_PROFILE_RELAYS];

  const envDmDiscoveryRelays = parseCommaList(env.DM_DISCOVERY_RELAYS);
  const dmDiscoveryRelays =
    envDmDiscoveryRelays.length > 0
      ? envDmDiscoveryRelays
      : [...DEFAULT_DM_DISCOVERY_RELAYS];

  const devMode =
    parseBooleanFlag(env.MARKETPLACE_DEV_MODE) ?? nodeEnv !== 'production';

  const apiKeys = new ApiKeyService({
    db,
    bootstrapApiKey: env.MODERATION_API_KEY?.trim() || null,
  });

  const moderation = new ModerationService({
    db,
    relay,
    blossom,
    apiKeys,
    staticBlockedPubkeys: blockedPubkeys,
    defaultPolicy: defaultModerationPolicy,
  });

  const authSession = new AuthSessionService({
    db,
    apiKeys,
    getPolicy: () => moderation.getPolicy(),
    configuredAdminPubkeys,
    sessionSecret: env.SESSION_SECRET?.trim() || null,
    publicUrl: configuredPublicUrl,
    nodeEnv,
    devMode,
    mcpEndpoint: MCP_MOUNT_PATH,
  });

  const baseAppConfig: AppConfigResponse = {
    relayUrl: relayPublicUrl,
    blossomUrl: blossomUrlForConfig,
    blossomUploadMaxBytes: blossomEnabled ? blossomMaxUploadBytes : 0,
    scrupleNetwork,
    defaultEcashMints,
    explorerUrl: chainVerifier.explorerUrl,
    profileRelays,
    dmDiscoveryRelays,
    categories: [...MARKETPLACE_CATEGORIES],
    devMode,
    requireNip70,
    grainsPerXsl: GRAINS_PER_XSL_NUMBER,
    dustFloorGrains: DUST_FLOOR_GRAINS_NUMBER,
    moderationPolicy: moderation.getPolicy(),
    mcpEndpoint: MCP_MOUNT_PATH,
    adminConfigured: authSession.isAdminConfigured,
  };

  const getLiveAppConfig = (): AppConfigResponse => ({
    ...baseAppConfig,
    moderationPolicy: moderation.getPolicy(),
    mcpEndpoint: MCP_MOUNT_PATH,
    adminConfigured: authSession.isAdminConfigured,
  });

  const allowDevMockTx = nodeEnv !== 'production' && chainVerifier.mode === 'mock';

  const adminRouter = createAdminRouter({
    authSession,
    moderation,
    corsOrigin,
  });

  const mcpHandler = createMcpHandler({
    authSession,
    moderation,
    corsOrigin,
    mountPath: MCP_MOUNT_PATH,
  });

  const apiRouter = createApiRouter({
    config: baseAppConfig,
    getConfig: getLiveAppConfig,
    chainVerifier,
    mintResolver,
    getRelayStats: () => relay.getStats(),
    getBlossomStats: () => blossom.getStats(),
    allowDevMockTx,
    corsOrigin,
  });

  const seoRouter = createSeoRouter({
    db,
    resolvePublicOrigin: (req) =>
      resolveRequestPublicOrigin(req, configuredPublicUrl, httpUrl),
  });

  const staticHandler = createStaticSpaHandler(clientDistDir, {
    publicUrl: configuredPublicUrl,
    fallbackOrigin: httpUrl,
    db,
  });

  activeRequestHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 1. NIP-11 Relay Information Document (`Accept: application/nostr+json` on / and /ws)
    if (await relay.handleNip11(req, res)) {
      return;
    }
    // 2. Native Streamable HTTP MCP server (`/mcp`)
    if (await mcpHandler(req, res)) {
      return;
    }
    // 3. Crawlability routes (`/robots.txt`, `/sitemap.xml`)
    if (await seoRouter(req, res)) {
      return;
    }
    // 4. Nostr Auth, Merchant Submissions & Admin Moderation REST API (`/api/auth/*`, `/api/dev/claim-admin`, `/api/submissions/mine`, `/api/admin/*`)
    if (await adminRouter(req, res)) {
      return;
    }
    // 5. Non-custodial public & chain verification HTTP API (`/api/*`)
    if (await apiRouter(req, res)) {
      return;
    }
    // 6. Blossom media server (`/media/*`, BUD-01/02/11/12)
    if (blossom.enabled && (await blossom.handleHttp(req, res))) {
      return;
    }
    // 7. Built SPA client static files + history fallback with dynamic SEO & JSON-LD injection
    await staticHandler(req, res);
  };

  activeUpgradeHandler = (req, socket, head) => relay.handleUpgrade(req, socket, head);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await blossom.close();
    await relay.close();
    await new Promise<void>((resolveClose, rejectClose) => {
      httpServer.close((err) => (err ? rejectClose(err) : resolveClose()));
    });
    if (ownsDb) {
      db.close();
    }
  };

  return {
    httpServer,
    db,
    relay,
    blossom,
    chainVerifier,
    mintResolver,
    apiKeys,
    authSession,
    moderation,
    config: baseAppConfig,
    host,
    port: boundPort,
    httpUrl,
    relayUrl: relayPublicUrl,
    allowedRelayUrls,
    close,
  };
}

function tryLoadDotEnv(): void {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env'),
  ];
  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      try {
        process.loadEnvFile?.(filePath);
        break;
      } catch {
        // Ignore malformed or unreadable optional .env
      }
    }
  }
}

export async function startServer(
  options: MarketplaceServerOptions = {},
): Promise<MarketplaceServerInstance> {
  tryLoadDotEnv();
  const instance = await createMarketplaceServer(options);

  const shutdown = (signal: string): void => {
    console.log(`[scruple-marketplace] Received ${signal}, shutting down gracefully...`);
    void instance
      .close()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error('[scruple-marketplace] Error during shutdown:', err);
        process.exit(1);
      });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  const stats = instance.relay.getStats();
  console.log(
    `[scruple-marketplace] Listening on ${instance.httpUrl} | Relay: ${instance.relayUrl} | Chain: ${instance.chainVerifier.mode} (${instance.chainVerifier.network}) | Blossom: ${instance.blossom.enabled ? instance.blossom.mountPath : 'disabled'} | Events: ${stats.storedEvents} | Active listings: ${stats.activeListings}`,
  );

  return instance;
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  void startServer().catch((err) => {
    console.error('[scruple-marketplace] Failed to start server:', err);
    process.exit(1);
  });
}
