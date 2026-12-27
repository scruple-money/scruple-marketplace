import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API_KEY_SCOPES,
  NOSTR_KINDS,
  PENDING_REVIEW_OK_PREFIX,
  buildAuthTemplate,
  buildListingTemplate,
  buildStallTemplate,
  pubkeyToNpub,
  type AdminMerchantSummaryDTO,
  type AdminStatsDTO,
  type ApiKeyRecordDTO,
  type AppConfigResponse,
  type CreatedApiKeyDTO,
  type MerchantSubmissionDTO,
  type ModerationAuditEntryDTO,
  type ModerationQueueItemDTO,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import {
  MCP_PROTOCOL_VERSION,
  NIP98_HTTP_AUTH_KIND,
  SESSION_COOKIE_NAME,
  createMarketplaceServer,
  type AuthSessionResponseDTO,
  type MarketplaceServerInstance,
} from '../src/index.js';

const tempDirs: string[] = [];
const activeServers: MarketplaceServerInstance[] = [];

function makeTempDir(prefix = 'scruple-mkt-mod-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function buildNip98Header(
  sk: Uint8Array,
  method: string,
  url: string,
  createdAt = Math.floor(Date.now() / 1000),
): string {
  const ev = finalizeEvent(
    {
      kind: NIP98_HTTP_AUTH_KIND,
      created_at: createdAt,
      tags: [
        ['u', url],
        ['method', method.toUpperCase()],
      ],
      content: '',
    },
    sk,
  );
  return `Nostr ${Buffer.from(JSON.stringify(ev), 'utf8').toString('base64')}`;
}

async function loginWithChallengeCookie(
  httpUrl: string,
  sk: Uint8Array,
): Promise<{ cookie: string; session: AuthSessionResponseDTO }> {
  const pubkey = getPublicKey(sk);
  const chalRes = await fetch(`${httpUrl}/api/auth/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pubkey }),
  });
  expect(chalRes.status).toBe(200);
  const { challenge } = (await chalRes.json()) as { challenge: string; expiresAt: number };

  const signed = finalizeEvent(
    {
      kind: NIP98_HTTP_AUTH_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['challenge', challenge],
        ['u', `${httpUrl}/api/auth/verify`],
        ['method', 'POST'],
      ],
      content: '',
    },
    sk,
  );

  const verifyRes = await fetch(`${httpUrl}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: signed }),
  });
  expect(verifyRes.status).toBe(200);
  const setCookie = verifyRes.headers.get('set-cookie') ?? '';
  expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
  expect(setCookie).toContain('HttpOnly');
  expect(setCookie).toContain('Path=/');

  const cookiePair = setCookie.split(';')[0]!;
  const session = (await verifyRes.json()) as AuthSessionResponseDTO;
  return { cookie: cookiePair, session };
}

async function publishEventOverWs(
  server: MarketplaceServerInstance,
  sk: Uint8Array,
  event: NostrEvent,
): Promise<{ accepted: boolean; message: string }> {
  return new Promise((resolveWs, rejectWs) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    let authed = false;
    ws.on('error', rejectWs);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as unknown[];
      if (msg[0] === 'AUTH' && typeof msg[1] === 'string' && !authed) {
        const authEv = finalizeEvent(buildAuthTemplate(server.relayUrl, msg[1]), sk);
        ws.send(JSON.stringify(['AUTH', authEv]));
      } else if (msg[0] === 'OK' && !authed) {
        if (msg[2] !== true) {
          ws.close();
          rejectWs(new Error(`AUTH failed: ${String(msg[3])}`));
          return;
        }
        authed = true;
        ws.send(JSON.stringify(['EVENT', event]));
      } else if (msg[0] === 'OK' && msg[1] === event.id) {
        ws.close();
        resolveWs({ accepted: msg[2] === true, message: String(msg[3] ?? '') });
      }
    });
  });
}

async function queryPublicEventsOverWs(
  server: MarketplaceServerInstance,
  filter: Record<string, unknown>,
): Promise<NostrEvent[]> {
  return new Promise((resolveReq, rejectReq) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    const events: NostrEvent[] = [];
    ws.on('error', rejectReq);
    ws.on('open', () => {
      ws.send(JSON.stringify(['REQ', 'q1', filter]));
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as unknown[];
      if (msg[0] === 'EVENT' && msg[1] === 'q1') {
        events.push(msg[2] as NostrEvent);
      } else if (msg[0] === 'EOSE' && msg[1] === 'q1') {
        ws.close();
        resolveReq(events);
      }
    });
  });
}

async function uploadBlobToBlossom(
  httpUrl: string,
  sk: Uint8Array,
  pngBytes: Buffer,
): Promise<Response> {
  const sha256 = createHash('sha256').update(pngBytes).digest('hex');
  const nowSec = Math.floor(Date.now() / 1000);
  const authEv = finalizeEvent(
    {
      kind: NOSTR_KINDS.BLOSSOM_AUTH,
      created_at: nowSec,
      tags: [
        ['t', 'upload'],
        ['x', sha256],
        ['expiration', String(nowSec + 120)],
      ],
      content: 'Upload test image',
    },
    sk,
  );
  return fetch(`${httpUrl}/media/upload`, {
    method: 'PUT',
    headers: {
      Authorization: `Nostr ${Buffer.from(JSON.stringify(authEv), 'utf8').toString('base64')}`,
      'Content-Type': 'image/png',
    },
    body: new Uint8Array(pngBytes),
  });
}

const MINIMAL_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
);

async function mcpRpc(
  httpUrl: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${httpUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(payload),
  });
}

describe('Pre-Moderation, Admin Nostr Auth, Scoped API Keys & Streamable HTTP MCP (/mcp)', () => {
  it('enforces zero auto-posting: pending-review on WS, hidden from public REQ/FTS5/OG, visible in /api/submissions/mine', async () => {
    const dir = makeTempDir('scruple-zero-autopost-');
    const clientDistDir = join(dir, 'dist');
    mkdirSync(clientDistDir, { recursive: true });
    writeFileSync(
      join(clientDistDir, 'index.html'),
      `<!doctype html><html><head><title>Scruple Marketplace</title><meta property="og:title" content="Default" /></head><body></body></html>`,
    );

    const adminSk = generateSecretKey();
    const adminNpub = pubkeyToNpub(getPublicKey(adminSk));
    const merchantSk = generateSecretKey();
    const merchantPk = getPublicKey(merchantSk);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'mkt.sqlite'),
      clientDistDir,
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom'),
        ADMIN_NPUBS: adminNpub,
      },
    });
    activeServers.push(server);

    // Verify /api/config reflects live moderation metadata
    const cfg = (await (await fetch(`${server.httpUrl}/api/config`)).json()) as AppConfigResponse;
    expect(cfg.moderationPolicy).toEqual({
      listingsRequireApproval: true,
      stallsRequireApproval: false,
      reviewsRequireApproval: false,
    });
    expect(cfg.mcpEndpoint).toBe('/mcp');
    expect(cfg.adminConfigured).toBe(true);

    // Merchant publishes a kind:30402 listing over WS -> MUST receive pending-review:
    const listingEv = finalizeEvent(
      buildListingTemplate({
        slug: 'secret-quantum-widget',
        title: 'Secret Quantum Widget ZeroLeak',
        summary: 'Unique summary phrase that must not appear in public OG or FTS5 before approval',
        description: 'Full confidential pre-review details.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 1_200_000_000,
        acceptedRails: ['xsl-l1', 'xsl-ecash'],
      }),
      merchantSk,
    ) as unknown as NostrEvent;

    const wsRes = await publishEventOverWs(server, merchantSk, listingEv);
    expect(wsRes.accepted).toBe(true);
    expect(wsRes.message.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(true);

    // 1. Invisible to public REQ
    const publicListings = await queryPublicEventsOverWs(server, { kinds: [NOSTR_KINDS.LISTING] });
    expect(publicListings.length).toBe(0);

    // 2. Invisible to NIP-50 FTS5 search
    const searchListings = await queryPublicEventsOverWs(server, {
      kinds: [NOSTR_KINDS.LISTING],
      search: 'ZeroLeak',
    });
    expect(searchListings.length).toBe(0);

    // 3. Invisible to dynamic OG meta tags (NO privacy leak!)
    const ogHtml = await (
      await fetch(`${server.httpUrl}/listing/${merchantPk}/secret-quantum-widget`)
    ).text();
    expect(ogHtml).not.toContain('Secret Quantum Widget ZeroLeak');
    expect(ogHtml).not.toContain('Unique summary phrase');

    // 4. Visible to the merchant themselves via GET /api/submissions/mine (using NIP-98 AND cookie!)
    const mineUrl = `${server.httpUrl}/api/submissions/mine`;
    const unauthMine = await fetch(mineUrl);
    expect(unauthMine.status).toBe(401);

    const mineNip98Res = await fetch(mineUrl, {
      headers: { Authorization: buildNip98Header(merchantSk, 'GET', mineUrl) },
    });
    expect(mineNip98Res.status).toBe(200);
    const mineNip98 = (await mineNip98Res.json()) as {
      pubkey: string;
      submissions: MerchantSubmissionDTO[];
    };
    expect(mineNip98.pubkey).toBe(merchantPk);
    expect(mineNip98.submissions.length).toBe(1);
    expect(mineNip98.submissions[0]?.eventId).toBe(listingEv.id);
    expect(mineNip98.submissions[0]?.moderationStatus).toBe('pending');
    expect(mineNip98.submissions[0]?.parsedListing?.title).toBe('Secret Quantum Widget ZeroLeak');
  });

  it('enforces admin NIP-98 & challenge/cookie auth, 403 for non-admins, and 403 on /api/dev/claim-admin in production or when configured', async () => {
    const dir = makeTempDir('scruple-auth-');
    const adminSk = generateSecretKey();
    const adminPk = getPublicKey(adminSk);
    const userSk = generateSecretKey();
    const userPk = getPublicKey(userSk);

    // Case A: Server with ADMIN_PUBKEYS configured
    const srvConfigured = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'configured.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom-a'),
        ADMIN_PUBKEYS: adminPk,
      },
    });
    activeServers.push(srvConfigured);

    // Anonymous session check -> authenticated: false
    const anonSession = (await (
      await fetch(`${srvConfigured.httpUrl}/api/auth/session`)
    ).json()) as AuthSessionResponseDTO;
    expect(anonSession.authenticated).toBe(false);
    expect(anonSession.isAdmin).toBe(false);
    expect(anonSession.actorType).toBe('none');
    expect(anonSession.adminConfigured).toBe(true);

    // Non-admin user logs in via challenge/cookie -> authenticated, isAdmin: false, 403 on /api/admin/stats
    const userLogin = await loginWithChallengeCookie(srvConfigured.httpUrl, userSk);
    expect(userLogin.session.authenticated).toBe(true);
    expect(userLogin.session.pubkey).toBe(userPk);
    expect(userLogin.session.isAdmin).toBe(false);
    expect(userLogin.session.actorType).toBe('user');
    expect(userLogin.session.scopes).toEqual([]);

    const nonAdminStats = await fetch(`${srvConfigured.httpUrl}/api/admin/stats`, {
      headers: { Cookie: userLogin.cookie },
    });
    expect(nonAdminStats.status).toBe(403);

    // /api/dev/claim-admin MUST return 403 when ADMIN_PUBKEYS is configured
    const claimBlocked = await fetch(`${srvConfigured.httpUrl}/api/dev/claim-admin`, {
      method: 'POST',
      headers: { Cookie: userLogin.cookie },
    });
    expect(claimBlocked.status).toBe(403);

    // Admin logs in via challenge/cookie -> isAdmin: true, full scopes, can read stats & logout
    const adminLogin = await loginWithChallengeCookie(srvConfigured.httpUrl, adminSk);
    expect(adminLogin.session.authenticated).toBe(true);
    expect(adminLogin.session.pubkey).toBe(adminPk);
    expect(adminLogin.session.isAdmin).toBe(true);
    expect(adminLogin.session.actorType).toBe('admin');
    expect(adminLogin.session.scopes).toEqual([...API_KEY_SCOPES]);

    // Verify CORS echoes Origin with Allow-Credentials: true for browser cookies
    const corsRes = await fetch(`${srvConfigured.httpUrl}/api/auth/session`, {
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: adminLogin.cookie,
      },
    });
    expect(corsRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(corsRes.headers.get('access-control-allow-credentials')).toBe('true');
    expect(corsRes.headers.get('access-control-allow-methods')).toContain('PATCH');
    expect(corsRes.headers.get('access-control-allow-methods')).toContain('DELETE');

    const adminStatsRes = await fetch(`${srvConfigured.httpUrl}/api/admin/stats`, {
      headers: { Cookie: adminLogin.cookie },
    });
    expect(adminStatsRes.status).toBe(200);

    // Admin can also call /api/admin/stats directly with headless NIP-98 (zero cookies)
    const statsUrl = `${srvConfigured.httpUrl}/api/admin/stats`;
    const nip98Stats = await fetch(statsUrl, {
      headers: { Authorization: buildNip98Header(adminSk, 'GET', statsUrl) },
    });
    expect(nip98Stats.status).toBe(200);

    // Logout clears cookie
    const logoutRes = await fetch(`${srvConfigured.httpUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: adminLogin.cookie },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    // Case B: Production mode with NO env admins -> /api/dev/claim-admin MUST still return 403!
    const srvProd = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'prod.sqlite'),
      env: {
        NODE_ENV: 'production',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom-b'),
      },
    });
    activeServers.push(srvProd);

    const prodUser = await loginWithChallengeCookie(srvProd.httpUrl, userSk);
    const prodClaim = await fetch(`${srvProd.httpUrl}/api/dev/claim-admin`, {
      method: 'POST',
      headers: { Cookie: prodUser.cookie },
    });
    expect(prodClaim.status).toBe(403);

    // Case C: Development mode with NO env admins -> authenticated user can claim dev admin!
    const srvDev = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'dev.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom-c'),
      },
    });
    activeServers.push(srvDev);

    const devUser = await loginWithChallengeCookie(srvDev.httpUrl, userSk);
    expect(devUser.session.isAdmin).toBe(false);
    expect(devUser.session.adminConfigured).toBe(false);
    expect(devUser.session.devMode).toBe(true);

    const devClaimRes = await fetch(`${srvDev.httpUrl}/api/dev/claim-admin`, {
      method: 'POST',
      headers: { Cookie: devUser.cookie },
    });
    expect(devClaimRes.status).toBe(200);
    const claimed = (await devClaimRes.json()) as AuthSessionResponseDTO;
    expect(claimed.isAdmin).toBe(true);
    expect(claimed.actorType).toBe('admin');

    const devStats = await fetch(`${srvDev.httpUrl}/api/admin/stats`, {
      headers: { Cookie: devUser.cookie },
    });
    expect(devStats.status).toBe(200);
  });

  it('enforces scoped Bearer smk_... API key lifecycle, rejects key management via Bearer, and honors revocation', async () => {
    const dir = makeTempDir('scruple-apikeys-');
    const adminSk = generateSecretKey();
    const adminPk = getPublicKey(adminSk);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'keys.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom'),
        ADMIN_PUBKEYS: adminPk,
        MODERATION_API_KEY: 'bootstrap-super-secret-token',
      },
    });
    activeServers.push(server);

    const { cookie: adminCookie } = await loginWithChallengeCookie(server.httpUrl, adminSk);

    // Static MODERATION_API_KEY authenticates with all 5 scopes, actorId = env:moderation_api_key
    const envSession = (await (
      await fetch(`${server.httpUrl}/api/auth/session`, {
        headers: { Authorization: 'Bearer bootstrap-super-secret-token' },
      })
    ).json()) as AuthSessionResponseDTO;
    expect(envSession.authenticated).toBe(true);
    expect(envSession.actorType).toBe('api_key');
    expect(envSession.actorId).toBe('env:moderation_api_key');
    expect(envSession.scopes).toEqual([...API_KEY_SCOPES]);

    // Bearer API keys (even static full-scope key) MUST be rejected with 403 on /api/admin/api-keys*!
    const bearerListKeys = await fetch(`${server.httpUrl}/api/admin/api-keys`, {
      headers: { Authorization: 'Bearer bootstrap-super-secret-token' },
    });
    expect(bearerListKeys.status).toBe(403);

    const bearerCreateKey = await fetch(`${server.httpUrl}/api/admin/api-keys`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer bootstrap-super-secret-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Escalation Attempt', scopes: ['moderation:read'] }),
    });
    expect(bearerCreateKey.status).toBe(403);

    // Admin creates a read-only agent key via cookie session
    const createRes = await fetch(`${server.httpUrl}/api/admin/api-keys`, {
      method: 'POST',
      headers: {
        Cookie: adminCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Read-Only Auditor Agent',
        scopes: ['moderation:read'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CreatedApiKeyDTO;
    expect(created.token).toMatch(/^smk_[0-9a-f]{64}$/);
    expect(created.keyPrefix).toBe(created.token.slice(0, 12));
    expect(created.scopes).toEqual(['moderation:read']);

    // Verify plaintext token is NEVER stored in SQLite
    const rawRow = server.db
      .prepare('SELECT key_hash FROM api_keys WHERE id = ?')
      .get(created.id) as { key_hash: string };
    expect(rawRow.key_hash).not.toBe(created.token);
    expect(rawRow.key_hash).toBe(
      createHash('sha256').update(created.token, 'utf8').digest('hex'),
    );

    // Read-only key CAN read /api/admin/stats
    const statsRes = await fetch(`${server.httpUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(statsRes.status).toBe(200);

    // Read-only key CANNOT write settings (403 insufficient_scope) or access /mcp (missing mcp:access -> 403)
    const patchRes = await fetch(`${server.httpUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${created.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ stallsRequireApproval: true }),
    });
    expect(patchRes.status).toBe(403);

    const mcpDeniedRes = await mcpRpc(
      server.httpUrl,
      { Authorization: `Bearer ${created.token}` },
      { jsonrpc: '2.0', id: 1, method: 'ping' },
    );
    expect(mcpDeniedRes.status).toBe(403);

    // List keys shows lastUsedAt populated and no plaintext token
    const listRes = await fetch(`${server.httpUrl}/api/admin/api-keys`, {
      headers: { Cookie: adminCookie },
    });
    expect(listRes.status).toBe(200);
    const { keys } = (await listRes.json()) as { keys: ApiKeyRecordDTO[] };
    expect(keys.length).toBe(1);
    expect(keys[0]?.lastUsedAt).not.toBeNull();
    expect((keys[0] as unknown as Record<string, unknown>).token).toBeUndefined();

    // Admin revokes key -> immediate 401 on subsequent use
    const revokeRes = await fetch(`${server.httpUrl}/api/admin/api-keys/${created.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()) as { ok: boolean; revoked: boolean }).toEqual({
      ok: true,
      revoked: true,
    });

    const revokedUse = await fetch(`${server.httpUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(revokedUse.status).toBe(401);
  });

  it('runs complete Streamable HTTP MCP 2025-03-26 workflow: initialize, tools/list, resources, reject, live WS approve broadcast, ban blocking WS & Blossom, policy & audit log', async () => {
    const dir = makeTempDir('scruple-mcp-e2e-');
    const adminSk = generateSecretKey();
    const adminPk = getPublicKey(adminSk);
    const goodMerchantSk = generateSecretKey();
    const goodMerchantPk = getPublicKey(goodMerchantSk);
    const spamMerchantSk = generateSecretKey();
    const spamMerchantPk = getPublicKey(spamMerchantSk);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'mcp.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom'),
        ADMIN_PUBKEYS: adminPk,
      },
    });
    activeServers.push(server);

    // GET /mcp -> 405 Method Not Allowed with Allow: POST
    const getMcpRes = await fetch(`${server.httpUrl}/mcp`);
    expect(getMcpRes.status).toBe(405);
    expect(getMcpRes.headers.get('allow')).toBe('POST');

    // Unauthenticated POST /mcp -> 401
    const unauthMcp = await mcpRpc(server.httpUrl, {}, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(unauthMcp.status).toBe(401);

    // Admin mints a full-scope Moderation Agent key + a read-only MCP key
    const { cookie: adminCookie } = await loginWithChallengeCookie(server.httpUrl, adminSk);
    const agentKey = (await (
      await fetch(`${server.httpUrl}/api/admin/api-keys`, {
        method: 'POST',
        headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Primary Moderation Agent',
          scopes: [...API_KEY_SCOPES],
        }),
      })
    ).json()) as CreatedApiKeyDTO;

    const readOnlyMcpKey = (await (
      await fetch(`${server.httpUrl}/api/admin/api-keys`, {
        method: 'POST',
        headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Read-Only MCP Observer',
          scopes: ['mcp:access', 'moderation:read'],
        }),
      })
    ).json()) as CreatedApiKeyDTO;

    const agentAuth = { Authorization: `Bearer ${agentKey.token}` };
    const roAuth = { Authorization: `Bearer ${readOnlyMcpKey.token}` };

    // 1. MCP initialize & notifications/initialized
    const initRes = await mcpRpc(server.httpUrl, agentAuth, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'vitest-agent', version: '1.0.0' },
      },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe('2025-03-26');
    expect(initJson.result.serverInfo.name).toBe('scruple-marketplace');

    const notifRes = await mcpRpc(server.httpUrl, agentAuth, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notifRes.status).toBe(202);

    // 2. tools/list exposes all 13 self-documenting moderation tools
    const toolsRes = await mcpRpc(server.httpUrl, agentAuth, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const toolsJson = (await toolsRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };
    };
    expect(toolsJson.result.tools.map((t) => t.name)).toEqual([
      'marketplace_get_stats',
      'marketplace_list_queue',
      'marketplace_inspect_event',
      'marketplace_approve_item',
      'marketplace_reject_item',
      'marketplace_remove_item',
      'marketplace_restore_item',
      'marketplace_list_merchants',
      'marketplace_ban_pubkey',
      'marketplace_unban_pubkey',
      'marketplace_delete_media',
      'marketplace_get_audit_log',
      'marketplace_update_policy',
    ]);

    // 3. Two merchants publish a stall + listings (listings enter pending!) + Blossom upload
    const goodStall = finalizeEvent(
      buildStallTemplate({
        name: 'Good Craft Workshop',
        tagline: 'Verified hardware',
        description: 'Quality goods',
      }),
      goodMerchantSk,
    ) as unknown as NostrEvent;
    expect((await publishEventOverWs(server, goodMerchantSk, goodStall)).accepted).toBe(true);

    const goodListing = finalizeEvent(
      buildListingTemplate({
        slug: 'hand-forged-compass',
        title: 'Hand-Forged Brass Field Compass',
        summary: 'Precision optical compass settled in Scruple',
        description: 'Machined brass housing with luminous bezel.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 900_000_000,
        acceptedRails: ['xsl-l1', 'xsl-ecash'],
      }),
      goodMerchantSk,
    ) as unknown as NostrEvent;
    const goodPubRes = await publishEventOverWs(server, goodMerchantSk, goodListing);
    expect(goodPubRes.accepted).toBe(true);
    expect(goodPubRes.message.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(true);

    const spamListing = finalizeEvent(
      buildListingTemplate({
        slug: 'sketchy-giveaway',
        title: 'Double Your XSL Instant Scam',
        summary: 'Totally suspicious offer',
        description: 'Send coins now.',
        listingType: 'digital',
        category: 'digital-downloads',
        priceGrains: 100_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
      spamMerchantSk,
    ) as unknown as NostrEvent;
    const spamPubRes = await publishEventOverWs(server, spamMerchantSk, spamListing);
    expect(spamPubRes.accepted).toBe(true);
    expect(spamPubRes.message.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(true);

    const uploadBeforeBan = await uploadBlobToBlossom(server.httpUrl, spamMerchantSk, MINIMAL_PNG);
    expect([200, 201]).toContain(uploadBeforeBan.status);
    const uploadedBlob = (await uploadBeforeBan.json()) as { sha256: string };

    // 4. Open a live public WebSocket subscriber BEFORE approval to prove immediate live fanout!
    const liveSubscriberPromise = new Promise<NostrEvent>((resolveLive, rejectLive) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
      const timer = setTimeout(() => {
        ws.close();
        rejectLive(new Error('Timed out waiting for live approved listing broadcast'));
      }, 5000);
      ws.on('error', (err) => {
        clearTimeout(timer);
        rejectLive(err);
      });
      ws.on('open', () => {
        ws.send(JSON.stringify(['REQ', 'live-feed', { kinds: [NOSTR_KINDS.LISTING] }]));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as unknown[];
        if (msg[0] === 'EVENT' && msg[1] === 'live-feed') {
          clearTimeout(timer);
          ws.close();
          resolveLive(msg[2] as NostrEvent);
        }
      });
    });

    // Wait briefly so EOSE settles and subscription is active
    await new Promise((r) => setTimeout(r, 80));

    // 5. MCP resources/list & resources/read (`marketplace://queue/pending`)
    const resListJson = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/list',
      })
    ).json()) as { result: { resources: Array<{ uri: string }> } };
    expect(resListJson.result.resources.map((r) => r.uri)).toEqual([
      'marketplace://stats',
      'marketplace://policy',
      'marketplace://queue/pending',
    ]);

    const resReadJson = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: 'marketplace://queue/pending' },
      })
    ).json()) as { result: { contents: Array<{ uri: string; text: string }> } };
    const pendingFromResource = JSON.parse(resReadJson.result.contents[0]!.text) as {
      items: ModerationQueueItemDTO[];
      total: number;
    };
    expect(pendingFromResource.total).toBe(2);

    // 6. Read-only MCP key attempting write tool returns clean `isError: true` (does not crash!)
    const roWriteAttempt = (await (
      await mcpRpc(server.httpUrl, roAuth, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'marketplace_approve_item',
          arguments: { event_id: goodListing.id },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(roWriteAttempt.result.isError).toBe(true);
    expect(roWriteAttempt.result.content[0]?.text).toContain('insufficient_scope');

    // 7. MCP marketplace_list_queue -> finds both pending listings
    const queueCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'marketplace_list_queue',
          arguments: { status: 'pending', kind: NOSTR_KINDS.LISTING },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(queueCall.result.isError).toBe(false);
    const queueData = JSON.parse(queueCall.result.content[0]!.text) as {
      items: ModerationQueueItemDTO[];
      total: number;
    };
    expect(queueData.total).toBe(2);

    // 8. MCP marketplace_reject_item on spam listing
    const rejectCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'marketplace_reject_item',
          arguments: {
            event_id: spamListing.id,
            reason: 'Violates marketplace anti-scam policy',
          },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(rejectCall.result.isError).toBe(false);
    const rejectedPayload = JSON.parse(rejectCall.result.content[0]!.text) as {
      ok: boolean;
      item: ModerationQueueItemDTO;
    };
    expect(rejectedPayload.item.moderationStatus).toBe('rejected');
    expect(rejectedPayload.item.moderationReason).toBe('Violates marketplace anti-scam policy');

    // 9. MCP marketplace_approve_item on good listing -> immediate live WS broadcast + public REQ visibility!
    const approveCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'marketplace_approve_item',
          arguments: {
            event_id: goodListing.id,
            reason: 'Verified physical product specs & pricing',
          },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(approveCall.result.isError).toBe(false);

    // Live public subscriber receives the newly approved listing in real time!
    const broadcasted = await liveSubscriberPromise;
    expect(broadcasted.id).toBe(goodListing.id);

    // Public REQ & NIP-50 search now return ONLY the approved listing (NOT the rejected spam listing)
    const publicAfterApprove = await queryPublicEventsOverWs(server, {
      kinds: [NOSTR_KINDS.LISTING],
    });
    expect(publicAfterApprove.map((e) => e.id)).toEqual([goodListing.id]);

    const searchAfterApprove = await queryPublicEventsOverWs(server, {
      kinds: [NOSTR_KINDS.LISTING],
      search: 'Compass',
    });
    expect(searchAfterApprove.map((e) => e.id)).toEqual([goodListing.id]);

    // 10. MCP marketplace_list_merchants & marketplace_delete_media
    const merchantsCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'marketplace_list_merchants', arguments: {} },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    const { merchants } = JSON.parse(merchantsCall.result.content[0]!.text) as {
      merchants: AdminMerchantSummaryDTO[];
    };
    expect(merchants.length).toBe(2);
    const goodMerchantSummary = merchants.find((m) => m.pubkey === goodMerchantPk);
    expect(goodMerchantSummary?.stallName).toBe('Good Craft Workshop');
    expect(goodMerchantSummary?.listingsCount.approved).toBe(1);

    const deleteMediaCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'marketplace_delete_media',
          arguments: { sha256: uploadedBlob.sha256, reason: 'Spammer image takedown' },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(deleteMediaCall.result.isError).toBe(false);
    expect(JSON.parse(deleteMediaCall.result.content[0]!.text)).toEqual({
      ok: true,
      deleted: true,
    });

    // 11. MCP marketplace_ban_pubkey -> blocks further WS writes AND Blossom uploads immediately!
    const banCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'marketplace_ban_pubkey',
          arguments: {
            pubkey: pubkeyToNpub(spamMerchantPk),
            reason: 'Confirmed scammer account',
            remove_events: true,
          },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(banCall.result.isError).toBe(false);
    const banPayload = JSON.parse(banCall.result.content[0]!.text) as {
      ok: boolean;
      removedEventsCount: number;
    };
    expect(banPayload.removedEventsCount).toBe(1);

    // Further WS writes from banned pubkey are rejected immediately
    const blockedListing = finalizeEvent(
      buildListingTemplate({
        slug: 'another-scam',
        title: 'Another Scam Attempt',
        summary: 'Blocked pubkey test',
        description: 'Should be blocked by relay.',
        listingType: 'digital',
        category: 'digital-downloads',
        priceGrains: 100_000_000,
        acceptedRails: ['xsl-l1'],
      }),
      spamMerchantSk,
    ) as unknown as NostrEvent;
    const blockedWsRes = await publishEventOverWs(server, spamMerchantSk, blockedListing);
    expect(blockedWsRes.accepted).toBe(false);
    expect(blockedWsRes.message).toContain('blocked');

    // Further Blossom uploads from banned pubkey are rejected immediately (403)
    const uploadAfterBan = await uploadBlobToBlossom(server.httpUrl, spamMerchantSk, MINIMAL_PNG);
    expect(uploadAfterBan.status).toBe(403);

    // 12. MCP marketplace_update_policy -> updates live GET /api/config & marketplace://policy!
    const policyCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'marketplace_update_policy',
          arguments: {
            stalls_require_approval: true,
            reviews_require_approval: true,
          },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(policyCall.result.isError).toBe(false);

    const liveCfg = (await (
      await fetch(`${server.httpUrl}/api/config`)
    ).json()) as AppConfigResponse;
    expect(liveCfg.moderationPolicy).toEqual({
      listingsRequireApproval: true,
      stallsRequireApproval: true,
      reviewsRequireApproval: true,
    });

    // 13. MCP marketplace_get_stats & marketplace_get_audit_log verify complete immutable audit trail
    const statsCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'marketplace_get_stats', arguments: {} },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    const statsData = JSON.parse(statsCall.result.content[0]!.text) as AdminStatsDTO;
    expect(statsData.activeApprovedListings).toBe(1);
    expect(statsData.blockedPubkeysCount).toBe(1);
    expect(statsData.listingsByStatus.removed).toBe(1);

    const auditCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 14,
        method: 'tools/call',
        params: { name: 'marketplace_get_audit_log', arguments: { limit: 20 } },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(auditCall.result.isError).toBe(false);
    const { entries } = JSON.parse(auditCall.result.content[0]!.text) as {
      entries: ModerationAuditEntryDTO[];
    };
    const actions = entries.map((e) => e.action);
    expect(actions).toContain('create_api_key');
    expect(actions).toContain('reject');
    expect(actions).toContain('approve');
    expect(actions).toContain('delete_blob');
    expect(actions).toContain('ban_pubkey');
    expect(actions).toContain('update_settings');
    expect(entries.some((e) => e.actorType === 'mcp')).toBe(true);

    // 14. Test remove -> restore -> unban via MCP & inspect_event
    const inspectCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 15,
        method: 'tools/call',
        params: { name: 'marketplace_inspect_event', arguments: { event_id: goodListing.id } },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(inspectCall.result.isError).toBe(false);
    const inspected = JSON.parse(inspectCall.result.content[0]!.text) as {
      item: ModerationQueueItemDTO;
      blocked: boolean;
      auditLog: ModerationAuditEntryDTO[];
    };
    expect(inspected.item.eventId).toBe(goodListing.id);
    expect(inspected.blocked).toBe(false);
    expect(inspected.auditLog.length).toBeGreaterThanOrEqual(1);

    const removeCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 16,
        method: 'tools/call',
        params: {
          name: 'marketplace_remove_item',
          arguments: { event_id: goodListing.id, reason: 'Temporary compliance hold' },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(removeCall.result.isError).toBe(false);
    expect((await queryPublicEventsOverWs(server, { kinds: [NOSTR_KINDS.LISTING] })).length).toBe(0);

    const restoreCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 17,
        method: 'tools/call',
        params: {
          name: 'marketplace_restore_item',
          arguments: { event_id: goodListing.id, target_status: 'approved', reason: 'Cleared review' },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(restoreCall.result.isError).toBe(false);
    expect((await queryPublicEventsOverWs(server, { kinds: [NOSTR_KINDS.LISTING] })).length).toBe(1);

    const unbanCall = (await (
      await mcpRpc(server.httpUrl, agentAuth, {
        jsonrpc: '2.0',
        id: 18,
        method: 'tools/call',
        params: {
          name: 'marketplace_unban_pubkey',
          arguments: { pubkey: spamMerchantPk, reason: 'Appeal granted' },
        },
      })
    ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(unbanCall.result.isError).toBe(false);
    expect(JSON.parse(unbanCall.result.content[0]!.text)).toMatchObject({
      ok: true,
      unblocked: true,
    });
  });

  it('covers Admin REST endpoints, single-use challenge replay defense, Admin NIP-98 on /mcp, and kind:1059 privacy isolation', async () => {
    const dir = makeTempDir('scruple-rest-privacy-');
    const adminSk = generateSecretKey();
    const adminPk = getPublicKey(adminSk);
    const merchantSk = generateSecretKey();
    const merchantPk = getPublicKey(merchantSk);
    const buyerSk = generateSecretKey();
    const buyerPk = getPublicKey(buyerSk);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'rest.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom'),
        ADMIN_PUBKEYS: adminPk,
      },
    });
    activeServers.push(server);

    // 1. Challenge replay defense: verifying the same challenge twice fails with 401
    const chalRes = await fetch(`${server.httpUrl}/api/auth/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pubkey: adminPk }),
    });
    const { challenge } = (await chalRes.json()) as { challenge: string; expiresAt: number };
    const authEvent = finalizeEvent(
      {
        kind: NIP98_HTTP_AUTH_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['challenge', challenge],
          ['method', 'POST'],
        ],
        content: '',
      },
      adminSk,
    );
    const firstVerify = await fetch(`${server.httpUrl}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: authEvent }),
    });
    expect(firstVerify.status).toBe(200);
    const adminCookie = (firstVerify.headers.get('set-cookie') ?? '').split(';')[0]!;

    const replayVerify = await fetch(`${server.httpUrl}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: authEvent }),
    });
    expect(replayVerify.status).toBe(401);

    // 2. Publish a pending listing AND a private kind:1059 gift wrap
    const listing = finalizeEvent(
      buildListingTemplate({
        slug: 'rest-api-listing',
        title: 'REST Moderated Item',
        summary: 'Moderated through /api/admin/*',
        description: 'Full item description.',
        listingType: 'physical',
        category: 'books-print',
        priceGrains: 500_000_000,
        acceptedRails: ['xsl-l1'],
      }),
      merchantSk,
    ) as unknown as NostrEvent;
    expect((await publishEventOverWs(server, merchantSk, listing)).accepted).toBe(true);

    const giftWrap = finalizeEvent(
      {
        kind: NOSTR_KINDS.GIFT_WRAP,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', buyerPk]],
        content: 'encrypted-private-order-payload',
      },
      merchantSk,
    ) as unknown as NostrEvent;
    expect((await publishEventOverWs(server, merchantSk, giftWrap)).accepted).toBe(true);

    // 3. Private kind:1059 MUST NEVER appear in /api/admin/queue or /api/admin/events/:id
    const queueRes = await fetch(`${server.httpUrl}/api/admin/queue?status=all`, {
      headers: { Cookie: adminCookie },
    });
    expect(queueRes.status).toBe(200);
    const queueBody = (await queueRes.json()) as {
      items: ModerationQueueItemDTO[];
      total: number;
    };
    expect(queueBody.items.some((i) => i.eventId === giftWrap.id)).toBe(false);
    expect(queueBody.items.some((i) => i.eventId === listing.id)).toBe(true);

    const inspectGiftRes = await fetch(`${server.httpUrl}/api/admin/events/${giftWrap.id}`, {
      headers: { Cookie: adminCookie },
    });
    expect(inspectGiftRes.status).toBe(404);

    // 4. Reject without reason -> 400; Reject with reason -> 200; Restore -> 200
    const badReject = await fetch(`${server.httpUrl}/api/admin/events/${listing.id}/reject`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '   ' }),
    });
    expect(badReject.status).toBe(400);

    const okReject = await fetch(`${server.httpUrl}/api/admin/events/${listing.id}/reject`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Missing clear photos' }),
    });
    expect(okReject.status).toBe(200);

    const okRestore = await fetch(`${server.httpUrl}/api/admin/events/${listing.id}/restore`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetStatus: 'approved', reason: 'Photos verified' }),
    });
    expect(okRestore.status).toBe(200);

    // 5. Ban & Unban via REST API
    const banRes = await fetch(`${server.httpUrl}/api/admin/blocked`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pubkey: merchantPk, reason: 'REST ban test', removeEvents: true }),
    });
    expect(banRes.status).toBe(201);

    const blockedList = await fetch(`${server.httpUrl}/api/admin/blocked`, {
      headers: { Cookie: adminCookie },
    });
    expect(blockedList.status).toBe(200);

    const unbanRes = await fetch(
      `${server.httpUrl}/api/admin/blocked/${merchantPk}?reason=Cleared`,
      { method: 'DELETE', headers: { Cookie: adminCookie } },
    );
    expect(unbanRes.status).toBe(200);

    // 6. Admin NIP-98 header directly works on POST /mcp (without Bearer key)
    const mcpUrl = `${server.httpUrl}/mcp`;
    const nip98McpRes = await mcpRpc(
      server.httpUrl,
      { Authorization: buildNip98Header(adminSk, 'POST', mcpUrl) },
      { jsonrpc: '2.0', id: 99, method: 'ping' },
    );
    expect(nip98McpRes.status).toBe(200);
    const pingBody = (await nip98McpRes.json()) as { jsonrpc: string; id: number; result: unknown };
    expect(pingBody).toEqual({ jsonrpc: '2.0', id: 99, result: {} });
  });
});
