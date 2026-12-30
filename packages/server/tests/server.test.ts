import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  DEFAULT_DM_DISCOVERY_RELAYS,
  DEFAULT_MAINNET_ECASH_MINTS,
  DUST_FLOOR_GRAINS_NUMBER,
  GRAINS_PER_XSL_NUMBER,
  MARKETPLACE_CATEGORIES,
  NOSTR_KINDS,
  PENDING_REVIEW_OK_PREFIX,
  buildAuthTemplate,
  buildListingTemplate,
  buildStallTemplate,
  formatAddressBech32m,
  parseListingEvent,
  pubkeyToNpub,
  type AppConfigResponse,
  type ChainAddressCheckResponse,
  type ChainTxVerificationResponse,
  type HealthResponse,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import { openDatabase } from '@scruple-marketplace/shared/db';
import { seedDevDatabase } from '../../../scripts/seed-dev.js';
import {
  ScrupleChainVerifier,
  createMarketplaceServer,
  injectDynamicOgMeta,
  type MarketplaceServerInstance,
} from '../src/index.js';

const SAMPLE_HASH_A = 'a'.repeat(64);
const SAMPLE_HASH_B = 'b'.repeat(64);
const SAMPLE_TXID_1 = '1'.repeat(64);
const SAMPLE_TXID_2 = '2'.repeat(64);
const MAINNET_ADDR_A = formatAddressBech32m('mainnet', 1, SAMPLE_HASH_A)!;
const MAINNET_ADDR_B = formatAddressBech32m('mainnet', 1, SAMPLE_HASH_B)!;

const tempDirs: string[] = [];
const activeServers: MarketplaceServerInstance[] = [];
const rawServers: HttpServer[] = [];

function makeTempDir(prefix = 'scruple-mkt-server-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (rawServers.length > 0) {
    const srv = rawServers.pop()!;
    await new Promise<void>((res) => srv.close(() => res()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ScrupleChainVerifier (read-only, non-custodial)', () => {
  it('supports explorer mode with TTL caching (5s mempool/unfound, 60s confirmed) and health fallback', async () => {
    let now = 1_700_000_000_000;
    const calls: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      calls.push(url);

      if (url.endsWith(`/api/tx/${SAMPLE_TXID_1}`)) {
        return new Response(
          JSON.stringify({
            txid: SAMPLE_TXID_1,
            confirmations: 3,
            status: 'confirmed',
            block_height: 45120,
            outputs: [{ addr_hash: SAMPLE_HASH_A, amount: 150_000_000 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith(`/api/tx/${SAMPLE_TXID_2}`)) {
        return new Response(
          JSON.stringify({
            txid: SAMPLE_TXID_2,
            confirmations: 0,
            status: 'mempool',
            double_spend_detected: false,
            block_height: null,
            outputs: [{ address: MAINNET_ADDR_B, amount: 50_000 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/api/tx/')) {
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }

      if (url.endsWith(`/api/address/${encodeURIComponent(MAINNET_ADDR_A)}`)) {
        return new Response(
          JSON.stringify({
            network: 'mainnet',
            balance: 150_000_000,
            received: 300_000_000,
            txCount: 2,
            history: [
              {
                txid: SAMPLE_TXID_1,
                confirmations: 3,
                block_height: 45120,
                wallet_outputs: [{ addr_hash: SAMPLE_HASH_A, amount: 150_000_000 }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/api/info')) {
        return new Response('not found', { status: 404 });
      }

      if (url.endsWith('/api/status')) {
        return new Response(JSON.stringify({ height: 45125, mempoolLen: 4 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('unexpected', { status: 500 });
    });

    const verifier = new ScrupleChainVerifier({
      mode: 'explorer',
      network: 'mainnet',
      explorerUrl: 'https://explorer.scruple.money',
      mempoolCacheTtlMs: 5_000,
      confirmedCacheTtlMs: 60_000,
      fetchFn: mockFetch,
      nowMs: () => now,
    });

    // Confirmed tx is cached for 60s
    const tx1a = await verifier.verifyTransaction(SAMPLE_TXID_1);
    expect(tx1a.found).toBe(true);
    expect(tx1a.confirmations).toBe(3);
    expect(tx1a.inMempool).toBe(false);
    expect(tx1a.blockHeight).toBe(45120);
    expect(tx1a.outputs).toEqual([
      { address: MAINNET_ADDR_A, addrHash: SAMPLE_HASH_A, amountGrains: 150_000_000 },
    ]);

    now += 30_000;
    const tx1b = await verifier.verifyTransaction(SAMPLE_TXID_1);
    expect(tx1b.confirmations).toBe(3);
    expect(calls.filter((u) => u.includes(SAMPLE_TXID_1)).length).toBe(1);

    // After 61s cache expires and refetches
    now += 31_000;
    await verifier.verifyTransaction(SAMPLE_TXID_1);
    expect(calls.filter((u) => u.includes(SAMPLE_TXID_1)).length).toBe(2);

    // Mempool tx uses shorter 5s cache
    const tx2 = await verifier.verifyTransaction(SAMPLE_TXID_2);
    expect(tx2.found).toBe(true);
    expect(tx2.inMempool).toBe(true);
    expect(tx2.outputs[0]?.address).toBe(MAINNET_ADDR_B);

    now += 3_000;
    await verifier.verifyTransaction(SAMPLE_TXID_2);
    expect(calls.filter((u) => u.includes(SAMPLE_TXID_2)).length).toBe(1);

    now += 3_000;
    await verifier.verifyTransaction(SAMPLE_TXID_2);
    expect(calls.filter((u) => u.includes(SAMPLE_TXID_2)).length).toBe(2);

    // 404 maps to found: false
    const missing = await verifier.verifyTransaction('f'.repeat(64));
    expect(missing.found).toBe(false);
    expect(missing.outputs).toEqual([]);

    // Address validation & explorer lookup
    const invalidAddr = await verifier.checkAddress('not-a-scruple-address');
    expect(invalidAddr.valid).toBe(false);
    expect(invalidAddr.addrHash).toBeNull();

    const validAddr = await verifier.checkAddress(MAINNET_ADDR_A);
    expect(validAddr.valid).toBe(true);
    expect(validAddr.addrHash).toBe(SAMPLE_HASH_A);
    expect(validAddr.network).toBe('mainnet');
    expect(validAddr.balanceGrains).toBe(150_000_000);
    expect(validAddr.recentTxs?.length).toBe(1);

    // Health falls back cleanly from /api/info (404) -> /api/status (200)
    const health = await verifier.getHealth();
    expect(health.reachable).toBe(true);
    expect(health.height).toBe(45125);
    expect(health.mempoolLen).toBe(4);
  });

  it('supports rpc mode with dynamic .cookie re-read on 401 and dsproof double-spend detection', async () => {
    const dir = makeTempDir('scruple-rpc-');
    const cookiePath = join(dir, '.cookie');
    writeFileSync(cookiePath, 'stale-cookie-token');

    let activeCookie = 'fresh-cookie-token';
    let rotated = false;

    const rpcServer = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const headerCookie = req.headers['x-scruple-cookie'];
        if (headerCookie !== activeCookie) {
          if (!rotated) {
            rotated = true;
            writeFileSync(cookiePath, activeCookie);
          }
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
          return;
        }

        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          method: string;
          params?: Record<string, unknown>;
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (body.method === 'info') {
          res.end(JSON.stringify({ ok: true, result: { network: 'mainnet', height: 88000, mempool_len: 2 } }));
        } else if (body.method === 'get_tx') {
          res.end(
            JSON.stringify({
              ok: true,
              result: {
                txid: SAMPLE_TXID_2,
                confirmations: 0,
                status: 'mempool',
                block_height: null,
                outputs: [{ addr_hash: SAMPLE_HASH_A, amount: 200_000 }],
              },
            }),
          );
        } else if (body.method === 'dsproofs') {
          res.end(
            JSON.stringify({
              ok: true,
              result: [{ original_txid: SAMPLE_TXID_2, conflicting_txid: '9'.repeat(64) }],
            }),
          );
        } else if (body.method === 'address_history') {
          res.end(
            JSON.stringify({
              ok: true,
              result: [
                {
                  txid: SAMPLE_TXID_2,
                  confirmations: 0,
                  block_height: null,
                  wallet_outputs: [{ addr_hash: SAMPLE_HASH_A, amount: 200_000 }],
                },
              ],
            }),
          );
        } else {
          res.end(JSON.stringify({ ok: false, error: 'unknown method' }));
        }
      });
    });
    rawServers.push(rpcServer);

    await new Promise<void>((resolveListen) => rpcServer.listen(0, '127.0.0.1', resolveListen));
    const rpcPort = (rpcServer.address() as AddressInfo).port;

    const verifier = new ScrupleChainVerifier({
      mode: 'rpc',
      network: 'mainnet',
      rpcUrl: `http://127.0.0.1:${rpcPort}`,
      rpcCookieFile: cookiePath,
    });

    // First call hits 401 with stale cookie, rotates `.cookie`, retries and succeeds
    const health = await verifier.getHealth();
    expect(health.reachable).toBe(true);
    expect(health.height).toBe(88000);
    expect(health.mempoolLen).toBe(2);

    // Double spend detected via dsproofs RPC
    const tx = await verifier.verifyTransaction(SAMPLE_TXID_2);
    expect(tx.found).toBe(true);
    expect(tx.inMempool).toBe(true);
    expect(tx.doubleSpendDetected).toBe(true);
    expect(tx.outputs[0]?.address).toBe(MAINNET_ADDR_A);
    expect(tx.outputs[0]?.amountGrains).toBe(200_000);

    const addr = await verifier.checkAddress(MAINNET_ADDR_A);
    expect(addr.valid).toBe(true);
    expect(addr.receivedGrains).toBe(200_000);
    expect(addr.txCount).toBe(1);
  });

  it('supports deterministic offline mock mode across tx and address checks', async () => {
    const verifier = new ScrupleChainVerifier({ mode: 'mock', network: 'mainnet' });
    expect((await verifier.verifyTransaction(SAMPLE_TXID_1)).found).toBe(false);

    verifier.registerMockTx({
      txid: SAMPLE_TXID_1,
      confirmations: 2,
      blockHeight: 100_042,
      outputs: [{ address: MAINNET_ADDR_A, amountGrains: 500_000_000 }],
    });

    const verified = await verifier.verifyTransaction(SAMPLE_TXID_1);
    expect(verified.found).toBe(true);
    expect(verified.confirmations).toBe(2);
    expect(verified.inMempool).toBe(false);
    expect(verified.outputs[0]).toEqual({
      address: MAINNET_ADDR_A,
      addrHash: SAMPLE_HASH_A,
      amountGrains: 500_000_000,
    });

    const addrRes = await verifier.checkAddress(MAINNET_ADDR_A);
    expect(addrRes.valid).toBe(true);
    expect(addrRes.receivedGrains).toBe(500_000_000);
    expect(addrRes.recentTxs?.length).toBe(1);
  });
});

describe('Dynamic Open Graph <meta> injection', () => {
  it('injects escaped OG metadata for /listing/:pubkey/:slug and /merchant/:pubkey', () => {
    const db = openDatabase(':memory:');
    try {
      const sk = generateSecretKey();
      const pubkey = getPublicKey(sk);
      const npub = pubkeyToNpub(pubkey);

      const stallEv = finalizeEvent(
        buildStallTemplate({
          name: 'Foundry & <Sons>',
          tagline: 'Precision "Hardware" for Scruple',
          description: 'Milled in Austin',
          bannerUrl: '/media/banner123.png',
        }),
        sk,
      ) as unknown as NostrEvent;

      const listingEv = finalizeEvent(
        buildListingTemplate({
          slug: 'brass-coin',
          title: 'Brass <Scruple> "Medallion"',
          summary: 'Hand-struck 45mm solid brass medallion',
          description: 'Full description',
          listingType: 'physical',
          category: 'art-collectibles',
          priceGrains: 450_000_000,
          acceptedRails: ['xsl-ecash'],
          images: ['/media/plate777.png'],
        }),
        sk,
      ) as unknown as NostrEvent;

      const insert = db.prepare(
        `INSERT INTO events (id, pubkey, created_at, kind, d_tag, tags_json, content, sig, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run(
        stallEv.id,
        stallEv.pubkey,
        stallEv.created_at,
        stallEv.kind,
        'default',
        JSON.stringify(stallEv.tags),
        stallEv.content,
        stallEv.sig,
        JSON.stringify(stallEv),
      );
      insert.run(
        listingEv.id,
        listingEv.pubkey,
        listingEv.created_at,
        listingEv.kind,
        'brass-coin',
        JSON.stringify(listingEv.tags),
        listingEv.content,
        listingEv.sig,
        JSON.stringify(listingEv),
      );

      const baseHtml = `<!doctype html><html><head><title>Scruple Marketplace</title><meta property="og:title" content="Old" /><meta property="og:image" content="/og-image.png" /></head><body></body></html>`;

      const listingHtml = injectDynamicOgMeta(
        baseHtml,
        `/listing/${npub}/brass-coin`,
        'https://marketplace.scruple.money',
        db,
      );
      expect(listingHtml).toContain(
        '<title>Brass &lt;Scruple&gt; "Medallion" — Scruple Marketplace</title>',
      );
      expect(listingHtml).toContain(
        'property="og:title" content="Brass &lt;Scruple&gt; &quot;Medallion&quot; — Scruple Marketplace"',
      );
      expect(listingHtml).toContain('4.5 XSL');
      expect(listingHtml).toContain('https://marketplace.scruple.money/media/plate777.png');
      expect(listingHtml).toContain('property="og:type" content="product"');
      expect(listingHtml).toContain('name="robots" content="index, follow"');
      expect(listingHtml).not.toContain('content="Old"');

      const merchantHtml = injectDynamicOgMeta(
        baseHtml,
        `/merchant/${pubkey}`,
        'https://marketplace.scruple.money',
        db,
      );
      expect(merchantHtml).toContain('Foundry &amp; &lt;Sons&gt; — Scruple Marketplace');
      expect(merchantHtml).toContain('1 listing');
      expect(merchantHtml).toContain('https://marketplace.scruple.money/media/banner123.png');
      expect(merchantHtml).toContain('property="og:type" content="profile"');
    } finally {
      db.close();
    }
  });
});

describe('createMarketplaceServer full HTTP + Relay + Blossom + SPA integration', () => {
  it('serves /api/config, /api/health, /api/chain/*, /api/dev/mock-tx, NIP-11, WS relay, Blossom & OG SPA', async () => {
    const dir = makeTempDir('scruple-srv-');
    const clientDistDir = join(dir, 'dist');
    const blossomDir = join(dir, 'blossom');
    mkdirSync(clientDistDir, { recursive: true });
    writeFileSync(
      join(clientDistDir, 'index.html'),
      `<!doctype html><html><head><title>Scruple Marketplace</title><meta property="og:title" content="Default" /><meta property="og:image" content="/og-image.png" /></head><body><div id="root"></div></body></html>`,
    );

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'test.sqlite'),
      clientDistDir,
      env: {
        NODE_ENV: 'development',
        SCRUPLE_NETWORK: 'mainnet',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: blossomDir,
      },
    });
    activeServers.push(server);

    // 1. GET /api/config
    const cfgRes = await fetch(`${server.httpUrl}/api/config`);
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as AppConfigResponse;
    expect(cfg.relayUrl).toBe(server.relayUrl);
    expect(cfg.blossomUrl).toBe('/media');
    expect(cfg.scrupleNetwork).toBe('mainnet');
    expect(cfg.defaultEcashMints).toEqual([...DEFAULT_MAINNET_ECASH_MINTS]);
    expect(cfg.dmDiscoveryRelays).toEqual([...DEFAULT_DM_DISCOVERY_RELAYS]);
    expect(cfg.categories.length).toBe(30);
    expect(cfg.categories.length).toBe(MARKETPLACE_CATEGORIES.length);
    expect(cfg.devMode).toBe(true);
    expect(cfg.requireNip70).toBe(false);
    expect(cfg.grainsPerXsl).toBe(GRAINS_PER_XSL_NUMBER);
    expect(cfg.dustFloorGrains).toBe(DUST_FLOOR_GRAINS_NUMBER);

    // 2. GET /api/health
    const healthRes = await fetch(`${server.httpUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as HealthResponse;
    expect(health.ok).toBe(true);
    expect(health.scrupleNetwork).toBe('mainnet');
    expect(health.blossom.enabled).toBe(true);
    expect(health.chain.reachable).toBe(true);

    // 3. Invalid txid -> 400
    const badTxRes = await fetch(`${server.httpUrl}/api/chain/tx/not-64-hex`);
    expect(badTxRes.status).toBe(400);

    // 4. Register mock L1 tx via POST /api/dev/mock-tx -> verify via /api/chain/tx & /api/chain/address
    const mockPostRes = await fetch(`${server.httpUrl}/api/dev/mock-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        txid: SAMPLE_TXID_1,
        confirmations: 1,
        outputs: [{ address: MAINNET_ADDR_A, amountGrains: 1_500_000_000 }],
      }),
    });
    expect(mockPostRes.status).toBe(201);

    const txRes = await fetch(`${server.httpUrl}/api/chain/tx/${SAMPLE_TXID_1}`);
    expect(txRes.status).toBe(200);
    const txData = (await txRes.json()) as ChainTxVerificationResponse;
    expect(txData.found).toBe(true);
    expect(txData.confirmations).toBe(1);
    expect(txData.outputs[0]?.address).toBe(MAINNET_ADDR_A);
    expect(txData.outputs[0]?.amountGrains).toBe(1_500_000_000);

    const addrRes = await fetch(
      `${server.httpUrl}/api/chain/address/${encodeURIComponent(MAINNET_ADDR_A)}`,
    );
    expect(addrRes.status).toBe(200);
    const addrData = (await addrRes.json()) as ChainAddressCheckResponse;
    expect(addrData.valid).toBe(true);
    expect(addrData.receivedGrains).toBe(1_500_000_000);

    // 5. NIP-11 relay metadata on / and /ws
    const nip11Res = await fetch(`${server.httpUrl}/`, {
      headers: { Accept: 'application/nostr+json' },
    });
    expect(nip11Res.status).toBe(200);
    const nip11 = (await nip11Res.json()) as { name: string; supported_nips: number[] };
    expect(nip11.name).toBe('Scruple Marketplace');
    expect(nip11.supported_nips).toContain(42);
    expect(nip11.supported_nips).toContain(50);

    // 6. Blossom info endpoint
    const mediaRes = await fetch(`${server.httpUrl}/media`);
    expect(mediaRes.status).toBe(200);

    // 7. WebSocket relay upgrade: NIP-42 AUTH + publish listing -> strictly pending-review until approved!
    const merchantSk = generateSecretKey();
    const merchantPk = getPublicKey(merchantSk);
    const listingEvent = finalizeEvent(
      buildListingTemplate({
        slug: 'ws-test-audit',
        title: 'Live Relay Security Audit',
        summary: 'Published live through the unified server WebSocket relay',
        description: 'Detailed scope here.',
        listingType: 'service',
        category: 'code-review-audit',
        priceGrains: 2_500_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
      merchantSk,
    ) as unknown as NostrEvent;

    const okMessage = await new Promise<string>((resolveWs, rejectWs) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
      let authed = false;
      ws.on('error', rejectWs);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as unknown[];
        if (msg[0] === 'AUTH' && typeof msg[1] === 'string' && !authed) {
          const authEv = finalizeEvent(buildAuthTemplate(server.relayUrl, msg[1]), merchantSk);
          ws.send(JSON.stringify(['AUTH', authEv]));
        } else if (msg[0] === 'OK' && !authed) {
          if (msg[2] !== true) {
            rejectWs(new Error(`NIP-42 AUTH rejected: ${String(msg[3])}`));
            return;
          }
          authed = true;
          ws.send(JSON.stringify(['EVENT', listingEvent]));
        } else if (msg[0] === 'OK' && msg[1] === listingEvent.id) {
          if (msg[2] !== true) {
            rejectWs(new Error(`Listing EVENT rejected: ${String(msg[3])}`));
            return;
          }
          ws.close();
          resolveWs(String(msg[3] ?? ''));
        }
      });
    });
    expect(okMessage.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(true);

    // Before approval: MUST NOT leak into dynamic OG meta or activeListings!
    const ogPendingRes = await fetch(`${server.httpUrl}/listing/${merchantPk}/ws-test-audit`);
    expect(ogPendingRes.status).toBe(200);
    const ogPendingHtml = await ogPendingRes.text();
    expect(ogPendingHtml).not.toContain('Live Relay Security Audit');
    const healthPending = (await (await fetch(`${server.httpUrl}/api/health`)).json()) as HealthResponse;
    expect(healthPending.relay.activeListings).toBe(0);

    // Approve via moderation service -> now live in OG meta & activeListings!
    const approved = server.moderation.approveEvent(
      listingEvent.id,
      { actorType: 'admin', actorId: 'test-admin' },
      'Verified listing',
    );
    expect(approved?.item.moderationStatus).toBe('approved');

    const ogRes = await fetch(`${server.httpUrl}/listing/${merchantPk}/ws-test-audit`);
    expect(ogRes.status).toBe(200);
    const ogHtml = await ogRes.text();
    expect(ogHtml).toContain('<title>Live Relay Security Audit — Scruple Marketplace</title>');
    expect(ogHtml).toContain('25 XSL');
    expect(ogHtml).toContain('Published live through the unified server WebSocket relay');

    // Verify /api/health reports activeListings === 1 after approval
    const healthAfter = (await (await fetch(`${server.httpUrl}/api/health`)).json()) as HealthResponse;
    expect(healthAfter.relay.activeListings).toBe(1);
    expect(healthAfter.relay.storedEvents).toBeGreaterThanOrEqual(1);
  });

  it('strictly forbids POST /api/dev/mock-tx (403) in production and in non-mock modes', async () => {
    const dir = makeTempDir('scruple-prod-');

    // Case A: NODE_ENV=production even if SCRUPLE_CHAIN_BACKEND=mock
    const prodServer = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'prod.sqlite'),
      env: {
        NODE_ENV: 'production',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom-prod'),
      },
    });
    activeServers.push(prodServer);

    const resProd = await fetch(`${prodServer.httpUrl}/api/dev/mock-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        txid: SAMPLE_TXID_1,
        outputs: [{ address: MAINNET_ADDR_A, amountGrains: 10_000 }],
      }),
    });
    expect(resProd.status).toBe(403);

    // Case B: development mode with explorer backend (non-mock)
    const expServer = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'exp.sqlite'),
      env: {
        NODE_ENV: 'development',
        SCRUPLE_CHAIN_BACKEND: 'explorer',
        BLOSSOM_STORAGE_DIR: join(dir, 'blossom-exp'),
      },
    });
    activeServers.push(expServer);

    const resExp = await fetch(`${expServer.httpUrl}/api/dev/mock-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        txid: SAMPLE_TXID_1,
        outputs: [{ address: MAINNET_ADDR_A, amountGrains: 10_000 }],
      }),
    });
    expect(resExp.status).toBe(403);
  });

  it('serves seeded catalog over public WS REQ, NIP-50 FTS5 search, Blossom /media PNGs & dynamic OG meta', async () => {
    const dir = makeTempDir('scruple-seeded-');
    const dbPath = join(dir, 'seeded.sqlite');
    const blossomDir = join(dir, 'blossom');
    const clientDistDir = join(dir, 'dist');
    mkdirSync(clientDistDir, { recursive: true });
    writeFileSync(
      join(clientDistDir, 'index.html'),
      `<!doctype html><html><head><title>Scruple Marketplace</title></head><body><div id="root"></div></body></html>`,
    );

    const summary = seedDevDatabase({ dbPath, blossomDir, network: 'mainnet' });
    expect(summary.listings).toBe(12);
    expect(summary.pendingListings).toBe(2);
    expect(summary.blossomBlobs).toBe(25);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      clientDistDir,
      env: {
        NODE_ENV: 'development',
        SCRUPLE_NETWORK: 'mainnet',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: blossomDir,
      },
    });
    activeServers.push(server);

    const health = (await (await fetch(`${server.httpUrl}/api/health`)).json()) as HealthResponse;
    expect(health.relay.storedEvents).toBe(48);
    expect(health.relay.activeListings).toBe(12);
    expect(health.blossom.blobCount).toBe(25);

    // Seeded pending items MUST be hidden from public NIP-50 search (not in events_fts)
    const pendingSearchEvents = await new Promise<NostrEvent[]>((resolveReq, rejectReq) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
      const events: NostrEvent[] = [];
      ws.on('error', rejectReq);
      ws.on('open', () => {
        ws.send(JSON.stringify(['REQ', 'pending-search', { kinds: [NOSTR_KINDS.LISTING], search: 'titanium' }]));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as unknown[];
        if (msg[0] === 'EVENT' && msg[1] === 'pending-search') {
          events.push(msg[2] as NostrEvent);
        } else if (msg[0] === 'EOSE' && msg[1] === 'pending-search') {
          ws.close();
          resolveReq(events);
        }
      });
    });
    expect(pendingSearchEvents.length).toBe(0);

    // Public unauthenticated WS REQ + NIP-50 search
    const randomxEvents = await new Promise<NostrEvent[]>((resolveReq, rejectReq) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
      const events: NostrEvent[] = [];
      ws.on('error', rejectReq);
      ws.on('open', () => {
        ws.send(JSON.stringify(['REQ', 'search-sub', { kinds: [NOSTR_KINDS.LISTING], search: 'randomx' }]));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as unknown[];
        if (msg[0] === 'EVENT' && msg[1] === 'search-sub') {
          events.push(msg[2] as NostrEvent);
        } else if (msg[0] === 'EOSE' && msg[1] === 'search-sub') {
          ws.close();
          resolveReq(events);
        }
      });
    });

    expect(randomxEvents.length).toBe(1);
    const parsedListing = parseListingEvent(randomxEvents[0]!);
    expect(parsedListing?.slug).toBe('randomx-mining-rig-frame');
    expect(parsedListing?.acceptedRails).toEqual(['xsl-ecash', 'xsl-l1']);
    expect(parsedListing?.images[0]).toMatch(/^\/media\/[0-9a-f]{64}\.png$/);

    // Verify all 12 approved seeded listings span 12 distinct categories, support both rails across the catalog, and NEVER publish a static xslAddress
    const allSeededListings = await new Promise<NostrEvent[]>((resolveReq, rejectReq) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
      const events: NostrEvent[] = [];
      ws.on('error', rejectReq);
      ws.on('open', () => {
        ws.send(JSON.stringify(['REQ', 'all-listings', { kinds: [NOSTR_KINDS.LISTING] }]));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as unknown[];
        if (msg[0] === 'EVENT' && msg[1] === 'all-listings') {
          events.push(msg[2] as NostrEvent);
        } else if (msg[0] === 'EOSE' && msg[1] === 'all-listings') {
          ws.close();
          resolveReq(events);
        }
      });
    });
    expect(allSeededListings.length).toBe(12);
    const seededCategories = new Set<string>();
    let hasEcashListing = false;
    let hasOnChainListing = false;
    for (const ev of allSeededListings) {
      const parsed = parseListingEvent(ev)!;
      expect(parsed.acceptedRails.length).toBeGreaterThanOrEqual(1);
      if (parsed.acceptedRails.includes('xsl-ecash')) hasEcashListing = true;
      if (parsed.acceptedRails.includes('xsl-l1')) hasOnChainListing = true;
      expect(parsed.xslAddress).toBeNull();
      seededCategories.add(parsed.category);
    }
    expect(hasEcashListing).toBe(true);
    expect(hasOnChainListing).toBe(true);
    expect(seededCategories.size).toBe(12);

    // Seeded Blossom PNG served live over HTTP /media/<sha256>.png
    const imgRes = await fetch(`${server.httpUrl}${parsedListing!.images[0]}`);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    expect(imgBuf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    // Dynamic OG meta tag injection for seeded listing
    const ogRes = await fetch(
      `${server.httpUrl}/listing/${parsedListing!.pubkey}/${parsedListing!.slug}`,
    );
    expect(ogRes.status).toBe(200);
    const ogHtml = await ogRes.text();
    expect(ogHtml).toContain('RandomX Open-Air Mining Rig Frame');
    expect(ogHtml).toContain(`${server.httpUrl}${parsedListing!.images[0]}`);
  });
});
