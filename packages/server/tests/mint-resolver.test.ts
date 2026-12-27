import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SCASH_SQISIGN_PK_LEN,
  computeFederationId,
  type MintInfoResponse,
} from '@scruple-marketplace/shared';
import {
  MintUrlRejectedError,
  ScrupleMintResolver,
  createMarketplaceServer,
  isBlockedIpAddress,
  type MarketplaceServerInstance,
} from '../src/index.js';

const activeServers: MarketplaceServerInstance[] = [];
const rawServers: HttpServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.close();
  }
  while (rawServers.length > 0) {
    const srv = rawServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

function makeGuardianRaw(id: number, name: string, url: string, seedByte: number) {
  return {
    guardian_id: id,
    name,
    url,
    mldsa65_pk: seedByte.toString(16).padStart(2, '0').repeat(64),
    cold_master_pk: ((seedByte + 1) & 0xff).toString(16).padStart(2, '0').repeat(SCASH_SQISIGN_PK_LEN),
    hot_master_pk: ((seedByte + 2) & 0xff).toString(16).padStart(2, '0').repeat(SCASH_SQISIGN_PK_LEN),
  };
}

function makeValidFederationPayload(
  guardians: Array<{ id: number; name: string; url: string; seedByte: number }>,
  threshold = 4,
) {
  const rawGuardians = guardians.map((g) => makeGuardianRaw(g.id, g.name, g.url, g.seedByte));
  const federationId = computeFederationId({
    threshold,
    guardiansTotal: rawGuardians.length,
    suiteId: 1,
    guardians: rawGuardians.map((g) => ({
      guardianId: g.guardian_id,
      mldsa65Pk: g.mldsa65_pk,
      coldMasterPk: g.cold_master_pk,
      hotMasterPk: g.hot_master_pk,
    })),
  });
  return {
    federationId,
    payload: {
      federation_id: federationId,
      network: 'mainnet',
      suite_id: 1,
      status: 'ACTIVE',
      migration_target_fed_id: null,
      custody: {
        mode: 'federated_xsl2_tiered',
        threshold,
        guardians_total: rawGuardians.length,
        guardians: rawGuardians,
      },
    },
  };
}

const FIVE_GUARDIANS = [
  { id: 1, name: 'satoshirouter', url: 'https://scruple.satoshirouter.com', seedByte: 0x11 },
  { id: 2, name: 'grownostr', url: 'https://scruple.grownostr.org', seedByte: 0x22 },
  { id: 3, name: 'nostrlobby', url: 'https://scruple.nostrlobby.com', seedByte: 0x33 },
  { id: 4, name: 'scruple-eu', url: 'https://mint.scruple.eu', seedByte: 0x44 },
  { id: 5, name: 'peekbtc', url: 'https://scruple.peekbtc.com', seedByte: 0x55 },
];

describe('ScrupleMintResolver (SSRF-hardened SIP-0002 /v1/info resolver)', () => {
  it('blocks private, loopback, link-local, CGNAT, and non-routable IPv4/IPv6 addresses', () => {
    for (const blocked of [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      '2001:db8::1',
    ]) {
      expect(isBlockedIpAddress(blocked), `expected ${blocked} to be blocked`).toBe(true);
    }

    for (const allowed of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isBlockedIpAddress(allowed), `expected ${allowed} to be allowed`).toBe(false);
    }
  });

  it('rejects SSRF targets, credentials, query strings, and private DNS records in production mode', async () => {
    const resolver = new ScrupleMintResolver({
      allowLoopback: false,
      lookupFn: async (hostname) => {
        if (hostname === 'rebind.evil.test') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      },
      fetchFn: vi.fn(async () => new Response('{}', { status: 200 })),
    });

    for (const bad of [
      '',
      'http://scruple.grownostr.org',
      'http://127.0.0.1:8080',
      'https://127.0.0.1',
      'https://169.254.169.254',
      'https://10.0.0.1',
      'https://[::1]',
      'https://localhost',
      'https://mint.internal',
      'https://user:pass@scruple.grownostr.org',
      'https://scruple.grownostr.org?foo=bar',
      'https://rebind.evil.test',
    ]) {
      await expect(resolver.resolveMintInfo(bad)).rejects.toBeInstanceOf(MintUrlRejectedError);
    }
  });

  it('resolves, cryptographically verifies, caches, deduplicates, and rejects forged federation_id', async () => {
    let now = 1_700_000_000_000;
    const { federationId, payload } = makeValidFederationPayload(FIVE_GUARDIANS, 4);
    const calls: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://scruple.grownostr.org/v1/info') {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://forged.example/v1/info') {
        return new Response(
          JSON.stringify({ ...payload, federation_id: 'ff'.repeat(32) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://redirect.example/v1/info') {
        return new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/' } });
      }
      return new Response('not found', { status: 404 });
    });

    const resolver = new ScrupleMintResolver({
      allowLoopback: false,
      cacheTtlMs: 60_000,
      negativeCacheTtlMs: 10_000,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: mockFetch,
      nowMs: () => now,
    });

    // Deduplicate concurrent requests
    const [a, b] = await Promise.all([
      resolver.resolveMintInfo('https://scruple.grownostr.org/'),
      resolver.resolveMintInfo('https://SCRUPLE.GROWNostr.ORG'),
    ]);
    expect(a.reachable).toBe(true);
    expect(a.federationId).toBe(federationId);
    expect(a.federationIdVerified).toBe(true);
    expect(a.threshold).toBe(4);
    expect(a.guardiansTotal).toBe(5);
    expect(a.guardianUrls).toContain('https://scruple.satoshirouter.com');
    expect(a.guardianUrls).toContain('https://scruple.grownostr.org');
    expect(b.federationId).toBe(federationId);
    expect(calls.filter((u) => u.includes('grownostr')).length).toBe(1);

    // Cached within TTL
    now += 30_000;
    await resolver.resolveMintInfo('https://scruple.grownostr.org');
    expect(calls.filter((u) => u.includes('grownostr')).length).toBe(1);

    // Forged federation_id is rejected
    const forged = await resolver.resolveMintInfo('https://forged.example');
    expect(forged.reachable).toBe(false);
    expect(forged.federationId).toBeNull();
    expect(forged.error).toMatch(/federation_id mismatch/i);

    // HTTP redirect is rejected
    const redir = await resolver.resolveMintInfo('https://redirect.example');
    expect(redir.reachable).toBe(false);
    expect(redir.error).toMatch(/redirect/i);
  });

  it('prevents cache poisoning across URLs and safely fails over to verified peers on refresh', async () => {
    let now = 1_700_000_000_000;
    const realFed = makeValidFederationPayload(FIVE_GUARDIANS, 4);
    // Evil mint claims scruple.grownostr.org as one of its guardians with totally different keys
    const evilFed = makeValidFederationPayload(
      [
        { id: 1, name: 'evil-g1', url: 'https://evil.example', seedByte: 0xa1 },
        { id: 2, name: 'spoof-grownostr', url: 'https://scruple.grownostr.org', seedByte: 0xa2 },
        { id: 3, name: 'evil-g3', url: 'https://evil3.example', seedByte: 0xa3 },
      ],
      3,
    );

    let grownostrDown = false;
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url === 'https://evil.example/v1/info') {
        return new Response(JSON.stringify(evilFed.payload), { status: 200 });
      }
      if (url === 'https://scruple.grownostr.org/v1/info') {
        if (grownostrDown) return new Response('service unavailable', { status: 503 });
        return new Response(JSON.stringify(realFed.payload), { status: 200 });
      }
      if (url === 'https://scruple.satoshirouter.com/v1/info') {
        return new Response(JSON.stringify(realFed.payload), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const resolver = new ScrupleMintResolver({
      allowLoopback: false,
      cacheTtlMs: 60_000,
      negativeCacheTtlMs: 10_000,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: mockFetch,
      nowMs: () => now,
    });

    // 1. Resolving evil.example MUST NOT poison scruple.grownostr.org
    const evilInfo = await resolver.resolveMintInfo('https://evil.example');
    expect(evilInfo.federationId).toBe(evilFed.federationId);

    const realInfo = await resolver.resolveMintInfo('https://scruple.grownostr.org');
    expect(realInfo.federationId).toBe(realFed.federationId);
    expect(realInfo.federationId).not.toBe(evilFed.federationId);

    // 2. When TTL expires and scruple.grownostr.org is temporarily down, refresh safely uses
    //    verified peer scruple.satoshirouter.com (same federationId + still lists grownostr)
    now += 65_000;
    grownostrDown = true;
    const failoverInfo = await resolver.resolveMintInfo('https://scruple.grownostr.org');
    expect(failoverInfo.reachable).toBe(true);
    expect(failoverInfo.url).toBe('https://scruple.grownostr.org');
    expect(failoverInfo.federationId).toBe(realFed.federationId);
    expect(failoverInfo.guardianUrls).toContain('https://scruple.satoshirouter.com');
  });

  it('serves GET /api/mint/info on createMarketplaceServer with live HTTP mock guardian and SSRF errors', async () => {
    const mockMint = createHttpServer((req, res) => {
      if (req.url === '/v1/info') {
        const port = (mockMint.address() as AddressInfo).port;
        const localUrl = `http://127.0.0.1:${port}`;
        const fed = makeValidFederationPayload(
          [
            { id: 1, name: 'satoshirouter', url: 'https://scruple.satoshirouter.com', seedByte: 0x11 },
            { id: 2, name: 'local-grownostr', url: localUrl, seedByte: 0x22 },
            { id: 3, name: 'nostrlobby', url: 'https://scruple.nostrlobby.com', seedByte: 0x33 },
            { id: 4, name: 'scruple-eu', url: 'https://mint.scruple.eu', seedByte: 0x44 },
            { id: 5, name: 'peekbtc', url: 'https://scruple.peekbtc.com', seedByte: 0x55 },
          ],
          4,
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(fed.payload));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    rawServers.push(mockMint);
    await new Promise<void>((resolve) => mockMint.listen(0, '127.0.0.1', resolve));
    const mintPort = (mockMint.address() as AddressInfo).port;
    const mintUrl = `http://127.0.0.1:${mintPort}`;

    const server = await createMarketplaceServer({
      port: 0,
      dbPath: ':memory:',
      chainOptions: { mode: 'mock', network: 'mainnet' },
      blossomOptions: { enabled: false },
      env: { NODE_ENV: 'test' },
    });
    activeServers.push(server);

    // Valid loopback mint in test/dev mode returns 200 with cryptographically verified federationId
    const okRes = await fetch(
      `${server.httpUrl}/api/mint/info?url=${encodeURIComponent(mintUrl)}`,
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as MintInfoResponse;
    expect(okBody.reachable).toBe(true);
    expect(okBody.federationIdVerified).toBe(true);
    expect(okBody.federationId).toMatch(/^[0-9a-f]{64}$/);
    expect(okBody.threshold).toBe(4);
    expect(okBody.guardiansTotal).toBe(5);
    expect(okBody.guardianUrls).toContain('https://scruple.satoshirouter.com');
    expect(okBody.guardianUrls).toContain(mintUrl);

    // Missing url returns 400
    const missingRes = await fetch(`${server.httpUrl}/api/mint/info`);
    expect(missingRes.status).toBe(400);

    // Invalid url returns 400
    const badRes = await fetch(
      `${server.httpUrl}/api/mint/info?url=${encodeURIComponent('ftp://not-a-mint.example')}`,
    );
    expect(badRes.status).toBe(400);

    // Production server strictly rejects loopback/private mint URLs with 400
    const prodServer = await createMarketplaceServer({
      port: 0,
      dbPath: ':memory:',
      chainOptions: { mode: 'mock', network: 'mainnet' },
      blossomOptions: { enabled: false },
      env: { NODE_ENV: 'production' },
    });
    activeServers.push(prodServer);

    const ssrfRes = await fetch(
      `${prodServer.httpUrl}/api/mint/info?url=${encodeURIComponent(mintUrl)}`,
    );
    expect(ssrfRes.status).toBe(400);
  });
});
