import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  NOSTR_KINDS,
  pubkeyToNpub,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import {
  openDatabase,
  removeBlockedPubkey,
  upsertBlockedPubkey,
  type DatabaseSync,
} from '@scruple-marketplace/shared/db';
import {
  createBlossomModule,
  DEFAULT_ALLOWED_MIME_TYPES,
  type BlossomModule,
  type BlossomModuleConfig,
} from '../src/index.js';

interface BlossomTestHarness {
  server: Server;
  db: DatabaseSync;
  module: BlossomModule;
  baseUrl: string;
  storageDir: string;
  close(): Promise<void>;
}

const activeHarnesses: BlossomTestHarness[] = [];

async function startBlossom(
  overrides: Partial<Omit<BlossomModuleConfig, 'db' | 'storageDir'>> = {},
): Promise<BlossomTestHarness> {
  const storageDir = mkdtempSync(join(tmpdir(), 'scruple-marketplace-blossom-'));
  const db = openDatabase(':memory:');
  const module = createBlossomModule({
    db,
    storageDir,
    mountPath: '/media',
    maxUploadBytes: 1024 * 1024,
    ...overrides,
  });

  const server = createServer((req, res) => {
    void module.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const port = (server.address() as AddressInfo).port;
  const harness: BlossomTestHarness = {
    server,
    db,
    module,
    storageDir,
    baseUrl: `http://127.0.0.1:${port}${module.mountPath === '/' ? '' : module.mountPath}`,
    async close() {
      await module.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function signBlossomAuth(input: {
  sk: Uint8Array;
  verb: 'get' | 'upload' | 'list' | 'delete' | 'media';
  sha256?: string;
  serverHostname?: string;
  createdAt?: number;
  expiresIn?: number;
  omitExpiration?: boolean;
}): NostrEvent {
  const now = input.createdAt ?? Math.floor(Date.now() / 1000);
  const tags: string[][] = [['t', input.verb]];
  if (input.sha256) {
    tags.push(['x', input.sha256]);
  }
  if (!input.omitExpiration) {
    tags.push(['expiration', String(now + (input.expiresIn ?? 3600))]);
  }
  if (input.serverHostname) {
    tags.push(['server', input.serverHostname]);
  }
  return finalizeEvent(
    {
      kind: NOSTR_KINDS.BLOSSOM_AUTH,
      created_at: now,
      tags,
      content: `Blossom ${input.verb}`,
    },
    input.sk,
  ) as unknown as NostrEvent;
}

function authHeader(event: NostrEvent, encoding: 'base64' | 'base64url' = 'base64url'): string {
  return `Nostr ${Buffer.from(JSON.stringify(event)).toString(encoding)}`;
}

afterEach(async () => {
  for (const h of activeHarnesses.splice(0)) {
    await h.close();
  }
});

describe('@scruple-marketplace/blossom', () => {
  const aliceSk = generateSecretKey();
  const alicePk = getPublicKey(aliceSk);
  const bobSk = generateSecretKey();
  const bobPk = getPublicKey(bobSk);
  const adminSk = generateSecretKey();
  const adminPk = getPublicKey(adminSk);

  const samplePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
  ]);
  const samplePngSha = sha256Hex(samplePng);

  const sampleWebp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0xde, 0xad, 0xbe, 0xef,
  ]);
  const sampleWebpSha = sha256Hex(sampleWebp);

  it('serves GET/HEAD /media info doc and CORS OPTIONS preflight', async () => {
    const h = await startBlossom();
    const res = await fetch(h.baseUrl);
    expect(res.status).toBe(200);
    const info = (await res.json()) as Record<string, unknown>;
    expect(info.mount_path).toBe('/media');
    expect(info.allowed_mime_types).toEqual([...DEFAULT_ALLOWED_MIME_TYPES]);
    expect(info.supported_buds).toEqual([1, 2, 6, 11, 12]);

    const opt = await fetch(`${h.baseUrl}/upload`, { method: 'OPTIONS' });
    expect(opt.status).toBe(204);
    expect(opt.headers.get('access-control-allow-origin')).toBe('*');
    expect(opt.headers.get('allow')).toContain('PUT');
  });

  it('supports HEAD /media/upload preflight and PUT /media/upload with atomic sharded storage', async () => {
    const h = await startBlossom();

    const uploadAuth = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
    });

    // BUD-06 preflight succeeds
    const preflight = await fetch(`${h.baseUrl}/upload`, {
      method: 'HEAD',
      headers: {
        Authorization: authHeader(uploadAuth, 'base64'),
        'X-SHA-256': samplePngSha,
        'X-Content-Length': String(samplePng.byteLength),
        'X-Content-Type': 'image/png',
      },
    });
    expect(preflight.status).toBe(200);

    // PUT upload using standard base64 token succeeds with 201
    const putRes = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader(uploadAuth, 'base64'),
        'Content-Type': 'image/png',
        'X-SHA-256': samplePngSha,
      },
      body: samplePng,
    });
    expect(putRes.status).toBe(201);
    const descriptor = (await putRes.json()) as {
      url: string;
      sha256: string;
      size: number;
      type: string;
      uploaded: number;
    };
    expect(descriptor.sha256).toBe(samplePngSha);
    expect(descriptor.size).toBe(samplePng.byteLength);
    expect(descriptor.type).toBe('image/png');
    expect(descriptor.url).toBe(`${h.baseUrl}/${samplePngSha}.png`);

    // Verify 2-char SHA-256 shard file exists on disk and .tmp is clean
    const shardPath = join(h.storageDir, samplePngSha.slice(0, 2), samplePngSha);
    expect(existsSync(shardPath)).toBe(true);
    expect(readdirSync(join(h.storageDir, '.tmp'))).toEqual([]);
    expect(h.module.getStats()).toEqual({ enabled: true, blobCount: 1 });

    // Re-uploading exact same bytes returns 200 (idempotent deduplication)
    const dupRes = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader(uploadAuth, 'base64url'),
        'Content-Type': 'image/png',
      },
      body: samplePng,
    });
    expect(dupRes.status).toBe(200);
    expect(h.module.getStats().blobCount).toBe(1);
  });

  it('serves public GET/HEAD with immutable caching, ETag 304, and HTTP Range 206/416', async () => {
    const h = await startBlossom();
    const uploadAuth = signBlossomAuth({ sk: aliceSk, verb: 'upload', sha256: samplePngSha });
    const put = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader(uploadAuth),
        'Content-Type': 'image/png',
      },
      body: samplePng,
    });
    expect(put.status).toBe(201);

    // Public GET with extension
    const getRes = await fetch(`${h.baseUrl}/${samplePngSha}.png`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('image/png');
    expect(getRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(getRes.headers.get('etag')).toBe(`"${samplePngSha}"`);
    expect(getRes.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(samplePng);

    // Public HEAD without extension
    const headRes = await fetch(`${h.baseUrl}/${samplePngSha}`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe(String(samplePng.byteLength));

    // Conditional ETag -> 304 Not Modified
    const notMod = await fetch(`${h.baseUrl}/${samplePngSha}.png`, {
      headers: { 'If-None-Match': `"${samplePngSha}"` },
    });
    expect(notMod.status).toBe(304);

    // Range request -> 206 Partial Content
    const rangeRes = await fetch(`${h.baseUrl}/${samplePngSha}.png`, {
      headers: { Range: 'bytes=2-5' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 2-5/${samplePng.byteLength}`);
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(samplePng.slice(2, 6));

    // Suffix range request -> last 4 bytes
    const suffixRes = await fetch(`${h.baseUrl}/${samplePngSha}.png`, {
      headers: { Range: 'bytes=-4' },
    });
    expect(suffixRes.status).toBe(206);
    expect(new Uint8Array(await suffixRes.arrayBuffer())).toEqual(samplePng.slice(-4));

    // Out-of-bounds range -> 416
    const badRange = await fetch(`${h.baseUrl}/${samplePngSha}.png`, {
      headers: { Range: 'bytes=999-1000' },
    });
    expect(badRange.status).toBe(416);
  });

  it('rejects bad auth, expired tokens, wrong hashes, oversized files, unsupported MIME, and blocked/non-allowlisted users', async () => {
    const h = await startBlossom({
      maxUploadBytes: 32,
      blockedPubkeys: [bobPk],
      writeAllowlistPubkeys: [pubkeyToNpub(alicePk), bobPk],
    });

    // Missing Authorization -> 401
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(401);

    // Expired token -> 401
    const expiredAuth = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
      expiresIn: -10,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(expiredAuth), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(401);

    // Wrong verb (t=delete on upload) -> 401
    const wrongVerb = signBlossomAuth({ sk: aliceSk, verb: 'delete', sha256: samplePngSha });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(wrongVerb), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(401);

    // Mismatched x tag -> 401
    const wrongX = signBlossomAuth({ sk: aliceSk, verb: 'upload', sha256: sampleWebpSha });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(wrongX), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(401);

    // Mismatched X-SHA-256 header -> 409
    const noXAuth = signBlossomAuth({ sk: aliceSk, verb: 'upload' });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: {
            Authorization: authHeader(noXAuth),
            'Content-Type': 'image/png',
            'X-SHA-256': sampleWebpSha,
          },
          body: samplePng,
        })
      ).status,
    ).toBe(409);

    // Unsupported MIME (text/html, image/svg+xml) -> 415
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(noXAuth), 'Content-Type': 'text/html' },
          body: Buffer.from('<script>alert(1)</script>'),
        })
      ).status,
    ).toBe(415);

    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(noXAuth), 'Content-Type': 'image/svg+xml' },
          body: Buffer.from('<svg></svg>'),
        })
      ).status,
    ).toBe(415);

    // Oversized body (> 32 bytes) -> 413
    const bigBuf = new Uint8Array(64).fill(0xaa);
    const bigAuth = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: sha256Hex(bigBuf),
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(bigAuth), 'Content-Type': 'image/png' },
          body: bigBuf,
        })
      ).status,
    ).toBe(413);

    // Blocked pubkey -> 403
    const bobAuth = signBlossomAuth({ sk: bobSk, verb: 'upload', sha256: samplePngSha });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(bobAuth), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(403);

    // Non-allowlisted pubkey -> 403
    const outsiderSk = generateSecretKey();
    const outsiderAuth = signBlossomAuth({ sk: outsiderSk, verb: 'upload', sha256: samplePngSha });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(outsiderAuth), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(403);

    // Ensure no leaked temp files remain
    expect(readdirSync(join(h.storageDir, '.tmp'))).toEqual([]);
  });

  it('supports GET /media/list/<pubkey> pagination and uploader/admin-only DELETE', async () => {
    let clock = 1_750_000_000;
    const h = await startBlossom({
      adminPubkeys: [pubkeyToNpub(adminPk)],
      nowSec: () => clock,
    });

    // Alice uploads 2 blobs at different timestamps
    const auth1 = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(auth1), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(201);

    clock += 10;
    const auth2 = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: sampleWebpSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(auth2), 'Content-Type': 'image/webp' },
          body: sampleWebp,
        })
      ).status,
    ).toBe(201);

    // List by npub with cursor pagination
    const page1Res = await fetch(`${h.baseUrl}/list/${pubkeyToNpub(alicePk)}?limit=1`);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as Array<{ sha256: string }>;
    expect(page1.map((b) => b.sha256)).toEqual([sampleWebpSha]);

    const page2Res = await fetch(
      `${h.baseUrl}/list/${alicePk}?limit=1&cursor=${sampleWebpSha}`,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as Array<{ sha256: string }>;
    expect(page2.map((b) => b.sha256)).toEqual([samplePngSha]);

    // Bob (neither uploader nor admin) cannot delete Alice's blob -> 403
    const bobDel = signBlossomAuth({
      sk: bobSk,
      verb: 'delete',
      sha256: samplePngSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/${samplePngSha}`, {
          method: 'DELETE',
          headers: { Authorization: authHeader(bobDel) },
        })
      ).status,
    ).toBe(403);

    // Alice (uploader) deletes samplePng -> 204
    const aliceDel = signBlossomAuth({
      sk: aliceSk,
      verb: 'delete',
      sha256: samplePngSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/${samplePngSha}.png`, {
          method: 'DELETE',
          headers: { Authorization: authHeader(aliceDel) },
        })
      ).status,
    ).toBe(204);
    expect((await fetch(`${h.baseUrl}/${samplePngSha}.png`)).status).toBe(404);
    expect(h.module.getStats().blobCount).toBe(1);

    // Admin deletes Alice's remaining sampleWebp -> 204
    const adminDel = signBlossomAuth({
      sk: adminSk,
      verb: 'delete',
      sha256: sampleWebpSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/${sampleWebpSha}`, {
          method: 'DELETE',
          headers: { Authorization: authHeader(adminDel) },
        })
      ).status,
    ).toBe(204);
    expect(h.module.getStats().blobCount).toBe(0);
  });

  it('cleanly handles enabled: false mode', async () => {
    const h = await startBlossom({ enabled: false });
    expect(h.module.enabled).toBe(false);
    expect(h.module.getStats()).toEqual({ enabled: false, blobCount: 0 });
    expect(h.module.listAllBlobs()).toEqual([]);
    expect(await h.module.adminDeleteBlob(samplePngSha)).toBe(false);
    const res = await fetch(h.baseUrl);
    expect(res.status).toBe(404);
  });

  it('enforces live SQLite blocked_pubkeys on upload and supports admin listAllBlobs / adminDeleteBlob', async () => {
    let clock = 1_760_000_000;
    const h = await startBlossom({
      publicUrl: 'https://marketplace.scruple.money/media',
      nowSec: () => clock,
    });

    // Alice uploads PNG, Bob uploads WebP
    const aliceUpload = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(aliceUpload), 'Content-Type': 'image/png' },
          body: samplePng,
        })
      ).status,
    ).toBe(201);

    clock += 15;
    const bobUpload = signBlossomAuth({
      sk: bobSk,
      verb: 'upload',
      sha256: sampleWebpSha,
      createdAt: clock,
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'PUT',
          headers: { Authorization: authHeader(bobUpload), 'Content-Type': 'image/webp' },
          body: sampleWebp,
        })
      ).status,
    ).toBe(201);

    // Admin listAllBlobs lists newest first across all uploaders, supports pubkey/npub + pagination
    const allBlobs = h.module.listAllBlobs();
    expect(allBlobs).toHaveLength(2);
    expect(allBlobs[0]).toMatchObject({
      sha256: sampleWebpSha,
      pubkey: bobPk,
      mimeType: 'image/webp',
      extension: 'webp',
      url: `https://marketplace.scruple.money/media/${sampleWebpSha}.webp`,
    });
    expect(allBlobs[1].sha256).toBe(samplePngSha);

    const paged = h.module.listAllBlobs({ limit: 1, offset: 1 });
    expect(paged.map((b) => b.sha256)).toEqual([samplePngSha]);

    const aliceOnly = h.module.listAllBlobs({ pubkey: pubkeyToNpub(alicePk) });
    expect(aliceOnly.map((b) => b.sha256)).toEqual([samplePngSha]);

    // Admin takedown deletes both SQLite row and sharded file on disk
    const bobShardPath = join(h.storageDir, sampleWebpSha.slice(0, 2), sampleWebpSha);
    expect(existsSync(bobShardPath)).toBe(true);
    expect(await h.module.adminDeleteBlob(sampleWebpSha)).toBe(true);
    expect(existsSync(bobShardPath)).toBe(false);
    expect((await fetch(`${h.baseUrl}/${sampleWebpSha}.webp`)).status).toBe(404);
    expect(await h.module.adminDeleteBlob(sampleWebpSha)).toBe(false);
    expect(await h.module.adminDeleteBlob('not-a-sha256')).toBe(false);
    expect(h.module.getStats().blobCount).toBe(1);

    // Dynamically ban Bob in SQLite -> immediately rejected on HEAD preflight & PUT upload
    upsertBlockedPubkey(h.db, {
      pubkey: bobPk,
      reason: 'Abusive media uploads',
      blockedBy: adminPk,
    });

    const preflightBlocked = await fetch(`${h.baseUrl}/upload`, {
      method: 'HEAD',
      headers: {
        Authorization: authHeader(bobUpload),
        'X-SHA-256': sampleWebpSha,
        'X-Content-Length': String(sampleWebp.byteLength),
        'X-Content-Type': 'image/webp',
      },
    });
    expect(preflightBlocked.status).toBe(403);

    const putBlocked = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: { Authorization: authHeader(bobUpload), 'Content-Type': 'image/webp' },
      body: sampleWebp,
    });
    expect(putBlocked.status).toBe(403);

    // Unban Bob -> upload succeeds again immediately
    removeBlockedPubkey(h.db, bobPk);
    const putUnblocked = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: { Authorization: authHeader(bobUpload), 'Content-Type': 'image/webp' },
      body: sampleWebp,
    });
    expect(putUnblocked.status).toBe(201);
  });

  it('validates HEAD /media/upload errors, server-scoped publicUrl, and DELETE edge cases', async () => {
    const h = await startBlossom({
      publicUrl: 'https://marketplace.scruple.money/media',
      maxUploadBytes: 64,
    });

    // Server tag mismatch rejected -> 401
    const wrongServerAuth = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
      serverHostname: 'other.example.com',
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'HEAD',
          headers: {
            Authorization: authHeader(wrongServerAuth),
            'X-SHA-256': samplePngSha,
            'X-Content-Length': String(samplePng.byteLength),
            'X-Content-Type': 'image/png',
          },
        })
      ).status,
    ).toBe(401);

    // Matching server tag passes preflight & descriptor uses configured publicUrl
    const rightServerAuth = signBlossomAuth({
      sk: aliceSk,
      verb: 'upload',
      sha256: samplePngSha,
      serverHostname: 'marketplace.scruple.money',
    });
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'HEAD',
          headers: {
            Authorization: authHeader(rightServerAuth),
            'X-SHA-256': samplePngSha,
            'X-Content-Length': String(samplePng.byteLength),
            'X-Content-Type': 'image/png',
          },
        })
      ).status,
    ).toBe(200);

    // Preflight rejects oversized and unsupported MIME
    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'HEAD',
          headers: {
            Authorization: authHeader(rightServerAuth),
            'X-SHA-256': samplePngSha,
            'X-Content-Length': '999',
            'X-Content-Type': 'image/png',
          },
        })
      ).status,
    ).toBe(413);

    expect(
      (
        await fetch(`${h.baseUrl}/upload`, {
          method: 'HEAD',
          headers: {
            Authorization: authHeader(rightServerAuth),
            'X-SHA-256': samplePngSha,
            'X-Content-Length': String(samplePng.byteLength),
            'X-Content-Type': 'application/pdf',
          },
        })
      ).status,
    ).toBe(415);

    const putRes = await fetch(`${h.baseUrl}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader(rightServerAuth),
        'Content-Type': 'image/png',
      },
      body: samplePng,
    });
    expect(putRes.status).toBe(201);
    const desc = (await putRes.json()) as { url: string };
    expect(desc.url).toBe(`https://marketplace.scruple.money/media/${samplePngSha}.png`);

    // DELETE missing x tag -> 401
    const delNoX = signBlossomAuth({ sk: aliceSk, verb: 'delete' });
    expect(
      (
        await fetch(`${h.baseUrl}/${samplePngSha}`, {
          method: 'DELETE',
          headers: { Authorization: authHeader(delNoX) },
        })
      ).status,
    ).toBe(401);

    // DELETE non-existent blob -> 404
    const delMissing = signBlossomAuth({ sk: aliceSk, verb: 'delete', sha256: sampleWebpSha });
    expect(
      (
        await fetch(`${h.baseUrl}/${sampleWebpSha}`, {
          method: 'DELETE',
          headers: { Authorization: authHeader(delMissing) },
        })
      ).status,
    ).toBe(404);
  });
});
