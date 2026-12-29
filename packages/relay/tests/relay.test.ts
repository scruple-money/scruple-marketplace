import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  buildAuthTemplate,
  buildDeletionTemplate,
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildReviewReplyTemplate,
  buildReviewTemplate,
  buildStallTemplate,
  formatAddressBech32m,
  listingAddressTag,
  NOSTR_KINDS,
  pubkeyToNpub,
  type NostrEvent,
  type UnsignedEventTemplate,
} from '@scruple-marketplace/shared';
import {
  openDatabase,
  removeBlockedPubkey,
  setModerationPolicy,
  upsertBlockedPubkey,
  type DatabaseSync,
} from '@scruple-marketplace/shared/db';
import {
  AUTHOR_MISMATCH_MESSAGE,
  createRelayModule,
  EVENT_AUTH_REQUIRED_MESSAGE,
  GIFT_WRAP_RESTRICTED_MESSAGE,
  NIP70_REQUIRED_MESSAGE,
  PENDING_REVIEW_OK_MESSAGE,
  PRIVATE_REQ_AUTH_REQUIRED_MESSAGE,
  PUBKEY_BLOCKED_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SUPPORTED_NIPS,
  WRITE_ALLOWLIST_MESSAGE,
  type RelayModule,
  type RelayModuleConfig,
} from '../src/index.js';

interface TestUser {
  sk: Uint8Array;
  pk: string;
  npub: string;
  sign(template: UnsignedEventTemplate): NostrEvent;
}

function createTestUser(): TestUser {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return {
    sk,
    pk,
    npub: pubkeyToNpub(pk),
    sign(template: UnsignedEventTemplate): NostrEvent {
      return finalizeEvent(template, sk) as unknown as NostrEvent;
    },
  };
}

class WsTestClient {
  readonly ws: WebSocket;
  private readonly queue: unknown[][] = [];
  private readonly waiters: Array<{
    predicate: (msg: unknown[]) => boolean;
    resolve: (msg: unknown[]) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as unknown[];
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i];
        if (waiter.predicate(msg)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
          return;
        }
      }
      this.queue.push(msg);
    });
  }

  static async connect(url: string): Promise<{ client: WsTestClient; challenge: string }> {
    const ws = new WebSocket(url);
    const client = new WsTestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const authFrame = await client.nextMessage((m) => m[0] === 'AUTH');
    return { client, challenge: authFrame[1] as string };
  }

  send(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  nextMessage(
    predicate: (msg: unknown[]) => boolean = () => true,
    timeoutMs = 2500,
  ): Promise<unknown[]> {
    for (let i = 0; i < this.queue.length; i += 1) {
      if (predicate(this.queue[i])) {
        return Promise.resolve(this.queue.splice(i, 1)[0]);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  async expectNoMessage(
    predicate: (msg: unknown[]) => boolean,
    waitMs = 120,
  ): Promise<void> {
    for (const msg of this.queue) {
      if (predicate(msg)) {
        throw new Error(`Unexpected queued message: ${JSON.stringify(msg)}`);
      }
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) this.waiters.splice(idx, 1);
        resolve();
      }, waitMs);
      this.waiters.push({
        predicate,
        resolve: (msg) => {
          reject(new Error(`Unexpected message received: ${JSON.stringify(msg)}`));
        },
        reject,
        timer,
      });
    });
  }

  async authenticate(
    user: TestUser,
    relayUrl: string,
    challenge: string,
    createdAt?: number,
  ): Promise<[string, string, boolean, string]> {
    const authEvent = user.sign(buildAuthTemplate(relayUrl, challenge, createdAt));
    this.send(['AUTH', authEvent]);
    const ok = await this.nextMessage((m) => m[0] === 'OK' && m[1] === authEvent.id);
    return ok as [string, string, boolean, string];
  }

  async publish(event: NostrEvent): Promise<[string, string, boolean, string]> {
    this.send(['EVENT', event]);
    const ok = await this.nextMessage((m) => m[0] === 'OK' && m[1] === event.id);
    return ok as [string, string, boolean, string];
  }

  async query(subId: string, ...filters: Record<string, unknown>[]): Promise<NostrEvent[]> {
    this.send(['REQ', subId, ...filters]);
    const events: NostrEvent[] = [];
    while (true) {
      const msg = await this.nextMessage(
        (m) => (m[0] === 'EVENT' || m[0] === 'EOSE' || m[0] === 'CLOSED') && m[1] === subId,
      );
      if (msg[0] === 'EVENT') {
        events.push(msg[2] as NostrEvent);
      } else if (msg[0] === 'EOSE') {
        return events;
      } else {
        throw new Error(`Subscription closed unexpectedly: ${JSON.stringify(msg)}`);
      }
    }
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

interface RelayTestHarness {
  server: Server;
  db: DatabaseSync;
  module: RelayModule;
  httpBaseUrl: string;
  wsUrl: string;
  clients: WsTestClient[];
  connect(): Promise<{ client: WsTestClient; challenge: string }>;
  close(): Promise<void>;
}

const activeHarnesses: RelayTestHarness[] = [];

async function createHarness(
  overrides: Partial<Omit<RelayModuleConfig, 'db' | 'relayPublicUrl'>> = {},
): Promise<RelayTestHarness> {
  const db = openDatabase(':memory:');
  let relayModule!: RelayModule;

  const server = createServer((req, res) => {
    void relayModule.handleNip11(req, res).then((handled) => {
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
  const httpBaseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  relayModule = createRelayModule({
    db,
    relayPublicUrl: wsUrl,
    additionalAllowedRelayUrls: [`ws://localhost:${port}/ws`, `ws://127.0.0.1:${port}`],
    pingIntervalMs: 0,
    blossomUrl: '/media',
    publicUrl: 'https://marketplace.scruple.money',
    ...overrides,
  });

  server.on('upgrade', (req, socket, head) => {
    if (!relayModule.handleUpgrade(req, socket, head)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  const clients: WsTestClient[] = [];
  const harness: RelayTestHarness = {
    server,
    db,
    module: relayModule,
    httpBaseUrl,
    wsUrl,
    clients,
    async connect() {
      const res = await WsTestClient.connect(wsUrl);
      clients.push(res.client);
      return res;
    },
    async close() {
      for (const c of clients.splice(0)) {
        await c.close();
      }
      await relayModule.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };

  activeHarnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const h of activeHarnesses.splice(0)) {
    await h.close();
  }
});

describe('@scruple-marketplace/relay', () => {
  it('serves public marketplace REQ reads and live updates without NIP-42 AUTH', async () => {
    const h = await createHarness({
      defaultModerationPolicy: { listingsRequireApproval: false },
    });
    const merchant = createTestUser();

    // Unauthenticated reader opens a live subscription before any listing exists
    const { client: reader } = await h.connect();
    const initial = await reader.query('public-feed', { kinds: [NOSTR_KINDS.LISTING] });
    expect(initial).toEqual([]);

    // Merchant authenticates and publishes a stall + listing
    const { client: writer, challenge } = await h.connect();
    const authOk = await writer.authenticate(merchant, h.wsUrl, challenge);
    expect(authOk[2]).toBe(true);

    const stall = merchant.sign(
      buildStallTemplate({
        name: 'Foundry Hardware',
        tagline: 'RandomX rigs and air-gapped signers',
        acceptedRails: ['xsl-ecash'],
      }),
    );
    const stallOk = await writer.publish(stall);
    expect(stallOk[2]).toBe(true);

    const listing = merchant.sign(
      buildListingTemplate({
        slug: 'randomx-rig-frame',
        title: 'RandomX Open-Air Rig Frame',
        summary: 'CNC aluminum frame for quiet mining',
        description: 'Sturdy frame built for efficient RandomX CPU nodes.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 250_000_000,
        acceptedRails: ['xsl-ecash'],
        stock: 5,
        condition: 'new',
        tags: ['randomx', 'hardware'],
      }),
    );
    const listingOk = await writer.publish(listing);
    expect(listingOk[2]).toBe(true);

    // Unauthenticated reader receives the listing in real time
    const liveFrame = await reader.nextMessage(
      (m) => m[0] === 'EVENT' && m[1] === 'public-feed',
    );
    expect((liveFrame[2] as NostrEvent).id).toBe(listing.id);

    // Fresh unauthenticated reader queries stored public events
    const { client: reader2 } = await h.connect();
    const fetched = await reader2.query('browse', {
      kinds: [NOSTR_KINDS.MERCHANT_STALL, NOSTR_KINDS.LISTING],
    });
    expect(fetched.map((e) => e.id).sort()).toEqual([stall.id, listing.id].sort());
    expect(h.module.getStats()).toEqual({
      connectedClients: 3,
      storedEvents: 2,
      activeListings: 1,
    });
  });

  it('requires NIP-42 AUTH for all EVENT writes and blocks author spoofing', async () => {
    const h = await createHarness();
    const alice = createTestUser();
    const bob = createTestUser();

    const { client, challenge } = await h.connect();

    const listing = alice.sign(
      buildListingTemplate({
        slug: 'audit-pack',
        title: 'Rust Security Audit',
        description: 'Fixed scope audit.',
        listingType: 'service',
        category: 'code-review-audit',
        priceGrains: 500_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
    );

    // 1. Unauthenticated write rejected with auth-required + fresh AUTH challenge
    client.send(['EVENT', listing]);
    const reAuth = await client.nextMessage((m) => m[0] === 'AUTH');
    expect(reAuth[1]).toBe(challenge);
    const unauthOk = await client.nextMessage((m) => m[0] === 'OK' && m[1] === listing.id);
    expect(unauthOk[2]).toBe(false);
    expect(unauthOk[3]).toBe(EVENT_AUTH_REQUIRED_MESSAGE);

    // 2. Bad AUTH (wrong challenge / wrong relay URL / expired) rejected
    const badChallenge = await client.authenticate(alice, h.wsUrl, 'wrong-challenge');
    expect(badChallenge[2]).toBe(false);
    const badRelay = await client.authenticate(alice, 'wss://evil.example/ws', challenge);
    expect(badRelay[2]).toBe(false);
    const expired = await client.authenticate(
      alice,
      h.wsUrl,
      challenge,
      Math.floor(Date.now() / 1000) - 3600,
    );
    expect(expired[2]).toBe(false);

    // 3. Valid AUTH succeeds (including additionalAllowedRelayUrls)
    const authed = await client.authenticate(
      alice,
      h.wsUrl.replace('127.0.0.1', 'localhost'),
      challenge,
    );
    expect(authed[2]).toBe(true);

    // 4. Alice cannot publish an event signed by Bob
    const bobsListing = bob.sign(
      buildListingTemplate({
        slug: 'bobs-item',
        title: 'Bob Hardware Kit',
        description: 'Signed by Bob.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 100_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
    );
    const spoofOk = await client.publish(bobsListing);
    expect(spoofOk[2]).toBe(false);
    expect(spoofOk[3]).toBe(AUTHOR_MISMATCH_MESSAGE);

    // 5. Kind 22242 cannot be published as EVENT
    const authAsEvent = alice.sign(buildAuthTemplate(h.wsUrl, challenge));
    const kind22242Ok = await client.publish(authAsEvent);
    expect(kind22242Ok[2]).toBe(false);
    expect(String(kind22242Ok[3])).toContain('22242');

    // 6. Tampered signature rejected
    const tampered: NostrEvent = { ...listing, content: 'Tampered content' };
    const tamperedOk = await client.publish(tampered);
    expect(tamperedOk[2]).toBe(false);
    expect(String(tamperedOk[3])).toContain('bad event id or signature');

    // 7. Genuine event from Alice accepted
    const validOk = await client.publish(listing);
    expect(validOk[2]).toBe(true);
  });

  it('enforces strict kind: 1059 privacy isolation across two users (historical, live, and FTS5)', async () => {
    const h = await createHarness();
    const alice = createTestUser();
    const bob = createTestUser();
    const mallory = createTestUser();
    const ephemeral1 = createTestUser();
    const ephemeral2 = createTestUser();
    const ephemeral3 = createTestUser();

    const { client: anonClient, challenge: anonChallenge } = await h.connect();
    const { client: aliceClient, challenge: aliceChallenge } = await h.connect();
    const { client: bobClient, challenge: bobChallenge } = await h.connect();
    const { client: malloryClient, challenge: malloryChallenge } = await h.connect();

    await aliceClient.authenticate(alice, h.wsUrl, aliceChallenge);
    await bobClient.authenticate(bob, h.wsUrl, bobChallenge);
    await malloryClient.authenticate(mallory, h.wsUrl, malloryChallenge);

    // Unauthenticated explicit REQ for kind 1059 triggers AUTH + CLOSED auth-required
    anonClient.send(['REQ', 'anon-private', { kinds: [NOSTR_KINDS.GIFT_WRAP] }]);
    const anonReAuth = await anonClient.nextMessage((m) => m[0] === 'AUTH');
    expect(anonReAuth[1]).toBe(anonChallenge);
    const anonClosed = await anonClient.nextMessage(
      (m) => m[0] === 'CLOSED' && m[1] === 'anon-private',
    );
    expect(anonClosed[2]).toBe(PRIVATE_REQ_AUTH_REQUIRED_MESSAGE);

    // Gift wrap without valid p tag rejected
    const badWrap = ephemeral1.sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: Math.floor(Date.now() / 1000) - 300,
      tags: [],
      content: 'ciphertext-no-recipient',
    });
    const badWrapOk = await aliceClient.publish(badWrap);
    expect(badWrapOk[2]).toBe(false);
    expect(String(badWrapOk[3])).toContain('recipient p tag');

    // Alice publishes ephemeral-key gift wraps: one to Bob, one self-copy to Alice
    const wrapForBob = ephemeral1.sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: Math.floor(Date.now() / 1000) - 3600, // backdated per NIP-59
      tags: [['p', bob.pk]],
      content: 'secret-order-payload-for-bob-only',
    });
    const wrapForAlice = ephemeral2.sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: Math.floor(Date.now() / 1000) - 1800,
      tags: [['p', alice.pk]],
      content: 'secret-self-copy-for-alice-only',
    });
    expect((await aliceClient.publish(wrapForBob))[2]).toBe(true);
    expect((await aliceClient.publish(wrapForAlice))[2]).toBe(true);

    // Verify kind: 1059 is NEVER indexed in SQLite events_fts
    const ftsCount = h.db
      .prepare('SELECT COUNT(*) AS cnt FROM events_fts WHERE event_id IN (?, ?)')
      .get(wrapForBob.id, wrapForAlice.id) as { cnt: number };
    expect(Number(ftsCount.cnt)).toBe(0);

    // Verify NIP-50 search cannot find secret text from kind: 1059
    const searchLeak = await anonClient.query('search-leak', { search: 'secret-order-payload' });
    expect(searchLeak).toEqual([]);

    // Unauthenticated REQ omitting kinds or querying by exact gift-wrap ID returns ZERO 1059 events
    const anonAll = await anonClient.query('anon-all', {});
    expect(anonAll.some((e) => e.kind === NOSTR_KINDS.GIFT_WRAP)).toBe(false);
    const anonById = await anonClient.query('anon-by-id', { ids: [wrapForBob.id] });
    expect(anonById).toEqual([]);

    // Bob queries kinds: [1059] with #p: [bob.pk] -> gets ONLY Bob's wrap
    const bobWraps = await bobClient.query('bob-dm', {
      kinds: [NOSTR_KINDS.GIFT_WRAP],
      '#p': [bob.pk],
    });
    expect(bobWraps.map((e) => e.id)).toEqual([wrapForBob.id]);

    // Bob queries kinds: [1059] omitting #p -> still strictly scoped to Bob
    const bobScoped = await bobClient.query('bob-scoped', { kinds: [NOSTR_KINDS.GIFT_WRAP] });
    expect(bobScoped.map((e) => e.id)).toEqual([wrapForBob.id]);

    // Mallory explicitly requests Bob's wraps -> rejected with CLOSED restricted
    malloryClient.send([
      'REQ',
      'mallory-snoop',
      { kinds: [NOSTR_KINDS.GIFT_WRAP], '#p': [bob.pk] },
    ]);
    const malloryClosed = await malloryClient.nextMessage(
      (m) => m[0] === 'CLOSED' && m[1] === 'mallory-snoop',
    );
    expect(malloryClosed[2]).toBe(GIFT_WRAP_RESTRICTED_MESSAGE);

    // Mallory queries unfiltered `{}` or by exact `ids: [wrapForBob.id]` -> never sees Bob's or Alice's wraps
    const malloryAll = await malloryClient.query('mallory-all', {});
    expect(malloryAll.some((e) => e.kind === NOSTR_KINDS.GIFT_WRAP)).toBe(false);
    const malloryById = await malloryClient.query('mallory-id', { ids: [wrapForBob.id] });
    expect(malloryById).toEqual([]);

    // Live fanout privacy isolation: Alice sends another wrap for Bob while Bob, Mallory & anon are subscribed
    const liveWrapForBob = ephemeral3.sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: Math.floor(Date.now() / 1000) - 60,
      tags: [['p', bob.pk]],
      content: 'live-secret-for-bob',
    });
    expect((await aliceClient.publish(liveWrapForBob))[2]).toBe(true);

    const bobLive = await bobClient.nextMessage(
      (m) => m[0] === 'EVENT' && m[1] === 'bob-dm',
    );
    expect((bobLive[2] as NostrEvent).id).toBe(liveWrapForBob.id);

    await malloryClient.expectNoMessage((m) => m[0] === 'EVENT');
    await anonClient.expectNoMessage((m) => m[0] === 'EVENT');
  });

  it('supports NIP-50 FTS5 search combined with kinds, authors, #t, #category, since, until, and limit', async () => {
    const h = await createHarness({
      defaultModerationPolicy: { listingsRequireApproval: false },
    });
    const merchantA = createTestUser();
    const merchantB = createTestUser();
    const now = Math.floor(Date.now() / 1000);

    const { client: cA, challenge: chA } = await h.connect();
    await cA.authenticate(merchantA, h.wsUrl, chA);
    const { client: cB, challenge: chB } = await h.connect();
    await cB.authenticate(merchantB, h.wsUrl, chB);

    const rigListing = merchantA.sign(
      buildListingTemplate({
        slug: 'randomx-rig',
        title: 'RandomX Silent Mining Rig',
        summary: 'Custom hardware enclosure for Scruple mining',
        description: 'High efficiency RandomX hardware frame.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 300_000_000,
        acceptedRails: ['xsl-ecash'],
        tags: ['randomx', 'mining'],
        createdAt: now - 100,
      }),
    );
    const bookListing = merchantA.sign(
      buildListingTemplate({
        slug: 'randomx-guide',
        title: 'RandomX Optimization Manual',
        summary: 'Printed technical guide to RandomX tuning',
        description: 'Paperback guide for hardware operators.',
        listingType: 'physical',
        category: 'books-print',
        priceGrains: 40_000_000,
        acceptedRails: ['xsl-ecash'],
        tags: ['randomx', 'book'],
        createdAt: now - 50,
      }),
    );
    const auditListing = merchantB.sign(
      buildListingTemplate({
        slug: 'randomx-audit',
        title: 'RandomX Pool Security Review',
        summary: 'Code audit for mining pools',
        description: 'Deep security review for RandomX pool software.',
        listingType: 'service',
        category: 'code-review-audit',
        priceGrains: 900_000_000,
        acceptedRails: ['xsl-ecash'],
        tags: ['randomx', 'security'],
        createdAt: now - 10,
      }),
    );

    expect((await cA.publish(rigListing))[2]).toBe(true);
    expect((await cA.publish(bookListing))[2]).toBe(true);
    expect((await cB.publish(auditListing))[2]).toBe(true);

    const { client: reader } = await h.connect();

    // Basic NIP-50 search
    const allRandomX = await reader.query('s1', {
      kinds: [NOSTR_KINDS.LISTING],
      search: 'randomx',
    });
    expect(allRandomX).toHaveLength(3);

    // Combined with #category
    const onlyHardware = await reader.query('s2', {
      kinds: [NOSTR_KINDS.LISTING],
      '#category': ['hardware-electronics'],
      search: 'randomx',
    });
    expect(onlyHardware.map((e) => e.id)).toEqual([rigListing.id]);

    // Combined with authors + #t + since/until + limit
    const filtered = await reader.query('s3', {
      kinds: [NOSTR_KINDS.LISTING],
      authors: [merchantA.pk],
      '#t': ['book'],
      since: now - 60,
      until: now,
      search: 'randomx manual',
      limit: 5,
    });
    expect(filtered.map((e) => e.id)).toEqual([bookListing.id]);

    // Limit respected
    const limited = await reader.query('s4', {
      kinds: [NOSTR_KINDS.LISTING],
      search: 'randomx',
      limit: 2,
    });
    expect(limited).toHaveLength(2);

    // FTS5 special-character sanitization (must not crash, strips syntax operators)
    const sanitized = await reader.query('s5', {
      kinds: [NOSTR_KINDS.LISTING],
      search: '"randomx" (mining):*^',
    });
    expect(sanitized.map((e) => e.id)).toContain(rigListing.id);

    // FTS5 operator keyword `OR` is safely quoted as a literal token (no syntax injection)
    const operatorQuoted = await reader.query('s6', {
      kinds: [NOSTR_KINDS.LISTING],
      search: '"randomx" OR (mining):*^',
    });
    expect(Array.isArray(operatorQuoted)).toBe(true);

    // Pure punctuation query safely yields empty results
    const punctuationOnly = await reader.query('s7', {
      kinds: [NOSTR_KINDS.LISTING],
      search: '***:::""()',
    });
    expect(punctuationOnly).toEqual([]);

    // Live subscription with NIP-50 search filter delivers only matching listings
    const liveSearchInit = await reader.query('s-live', {
      kinds: [NOSTR_KINDS.LISTING],
      search: 'federation',
    });
    expect(liveSearchInit).toEqual([]);

    const nonMatchingLive = merchantA.sign(
      buildListingTemplate({
        slug: 'ceramic-mug',
        title: 'Handmade Stoneware Mug',
        description: 'Kiln-fired ceramic mug.',
        listingType: 'physical',
        category: 'home-goods',
        priceGrains: 30_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
    );
    const matchingLive = merchantA.sign(
      buildListingTemplate({
        slug: 'ecash-mint-setup',
        title: 'SIP-0002 eCash Mint Setup',
        description: 'End-to-end federation deployment.',
        listingType: 'service',
        category: 'consulting-ops',
        priceGrains: 750_000_000,
        acceptedRails: ['xsl-ecash'],
      }),
    );
    expect((await cA.publish(nonMatchingLive))[2]).toBe(true);
    expect((await cA.publish(matchingLive))[2]).toBe(true);

    const liveHit = await reader.nextMessage((m) => m[0] === 'EVENT' && m[1] === 's-live');
    expect((liveHit[2] as NostrEvent).id).toBe(matchingLive.id);
  });

  it('handles replaceable (kind 0), addressable (30402) updates, and NIP-09 e & a deletions with FTS5 cleanup', async () => {
    const h = await createHarness({
      defaultModerationPolicy: { listingsRequireApproval: false },
    });
    const merchant = createTestUser();
    const attacker = createTestUser();
    const now = Math.floor(Date.now() / 1000);

    const { client, challenge } = await h.connect();
    await client.authenticate(merchant, h.wsUrl, challenge);

    const { client: attackerClient, challenge: attackerChallenge } = await h.connect();
    await attackerClient.authenticate(attacker, h.wsUrl, attackerChallenge);

    // 1. Replaceable kind: 0
    const meta1 = merchant.sign({
      kind: NOSTR_KINDS.METADATA,
      created_at: now - 20,
      tags: [],
      content: JSON.stringify({ name: 'oldmerchant', about: 'vintage bio' }),
    });
    const meta2 = merchant.sign({
      kind: NOSTR_KINDS.METADATA,
      created_at: now - 10,
      tags: [],
      content: JSON.stringify({ name: 'newmerchant', about: 'updated bio' }),
    });
    expect((await client.publish(meta1))[2]).toBe(true);
    expect((await client.publish(meta2))[2]).toBe(true);

    // Older replaceable event rejected
    const metaOlder = merchant.sign({
      kind: NOSTR_KINDS.METADATA,
      created_at: now - 30,
      tags: [],
      content: JSON.stringify({ name: 'stale' }),
    });
    expect((await client.publish(metaOlder))[2]).toBe(false);

    const metas = await client.query('q-meta', { kinds: [NOSTR_KINDS.METADATA] });
    expect(metas.map((e) => e.id)).toEqual([meta2.id]);
    expect(await client.query('s-old-meta', { search: 'vintage' })).toEqual([]);
    expect((await client.query('s-new-meta', { search: 'newmerchant' })).map((e) => e.id)).toEqual([
      meta2.id,
    ]);

    // 2. Addressable listing replacement updates events_fts and activeListings count
    const v1 = merchant.sign(
      buildListingTemplate({
        slug: 'brass-weight',
        title: 'Copper Scruple Weight',
        description: 'Early prototype.',
        listingType: 'physical',
        category: 'art-collectibles',
        priceGrains: 100_000_000,
        acceptedRails: ['xsl-ecash'],
        status: 'active',
        createdAt: now - 20,
      }),
    );
    expect((await client.publish(v1))[2]).toBe(true);
    expect(h.module.getStats().activeListings).toBe(1);

    const v2 = merchant.sign(
      buildListingTemplate({
        slug: 'brass-weight',
        title: 'Solid Brass Scruple Weight',
        description: 'Final CNC edition.',
        listingType: 'physical',
        category: 'art-collectibles',
        priceGrains: 150_000_000,
        acceptedRails: ['xsl-ecash'],
        status: 'paused',
        createdAt: now - 10,
      }),
    );
    expect((await client.publish(v2))[2]).toBe(true);
    expect(h.module.getStats().activeListings).toBe(0);

    // Old title removed from FTS5, new title searchable
    expect(await client.query('s-old-v1', { search: 'Copper' })).toEqual([]);
    expect((await client.query('s-new-v2', { search: 'Brass' })).map((e) => e.id)).toEqual([
      v2.id,
    ]);

    // 3. Attacker cannot delete merchant's listing via NIP-09
    const fakeDel = attacker.sign(
      buildDeletionTemplate({
        targetIds: [v2.id],
        targetAddresses: [listingAddressTag(merchant.pk, 'brass-weight')],
        createdAt: now,
      }),
    );
    expect((await attackerClient.publish(fakeDel))[2]).toBe(true);
    expect(h.module.eventStore.getEventById(v2.id)?.id).toBe(v2.id);

    // 4. Author deletes addressable listing via `a` tag
    const delByA = merchant.sign(
      buildDeletionTemplate({
        targetAddresses: [listingAddressTag(merchant.pk, 'brass-weight')],
        createdAt: now,
      }),
    );
    expect((await client.publish(delByA))[2]).toBe(true);
    expect(h.module.eventStore.getEventById(v2.id)).toBeNull();
    expect(await client.query('s-deleted-a', { search: 'Brass' })).toEqual([]);
    // Re-submitting tombstoned event is blocked
    const resubmitA = await client.publish(v2);
    expect(resubmitA[2]).toBe(false);
    expect(String(resubmitA[3])).toContain('deleted');

    // 5. Author deletes an event via `e` tag
    const listing2 = merchant.sign(
      buildListingTemplate({
        slug: 'linen-cap',
        title: 'Embroidered Linen Cap',
        description: 'Natural linen.',
        listingType: 'physical',
        category: 'apparel-merch',
        priceGrains: 80_000_000,
        acceptedRails: ['xsl-ecash'],
        createdAt: now - 5,
      }),
    );
    expect((await client.publish(listing2))[2]).toBe(true);

    const delByE = merchant.sign(
      buildDeletionTemplate({ targetIds: [listing2.id], createdAt: now }),
    );
    expect((await client.publish(delByE))[2]).toBe(true);
    expect(h.module.eventStore.getEventById(listing2.id)).toBeNull();
    expect(await client.query('s-deleted-e', { search: 'Embroidered' })).toEqual([]);
    expect((await client.publish(listing2))[2]).toBe(false);
  });

  it('validates marketplace schemas and strictly enforces kind: 30403 privacy invariant', async () => {
    const h = await createHarness();
    const merchant = createTestUser();
    const buyer = createTestUser();
    const coord = listingAddressTag(merchant.pk, 'audit-1');

    const { client: mClient, challenge: mCh } = await h.connect();
    await mClient.authenticate(merchant, h.wsUrl, mCh);

    const { client: bClient, challenge: bCh } = await h.connect();
    await bClient.authenticate(buyer, h.wsUrl, bCh);

    // Corrupt listing (missing price) rejected
    const badListing = merchant.sign({
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'no-price'],
        ['title', 'Broken Listing'],
      ],
      content: 'Missing price',
    });
    expect((await mClient.publish(badListing))[2]).toBe(false);

    // Both xsl-l1 and dual-rail listings & stalls are accepted at relay gate
    const l1Listing = merchant.sign({
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'l1-accepted-listing'],
        ['title', 'On-Chain Listing'],
        ['price', '5', 'XSL'],
        ['price_grains', '500000000'],
        ['type', 'physical'],
        ['category', 'hardware-electronics'],
        ['rail', 'xsl-l1'],
      ],
      content: 'On-chain settlement via per-order address.',
    });
    const l1ListingRes = await mClient.publish(l1Listing);
    expect(l1ListingRes[2]).toBe(true);

    const dualRailListing = merchant.sign({
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'dual-accepted-listing'],
        ['title', 'Dual Rail Listing'],
        ['price', '5', 'XSL'],
        ['price_grains', '500000000'],
        ['type', 'physical'],
        ['category', 'hardware-electronics'],
        ['rail', 'xsl-ecash'],
        ['rail', 'xsl-l1'],
      ],
      content: 'Accepts eCash or on-chain.',
    });
    const dualRes = await mClient.publish(dualRailListing);
    expect(dualRes[2]).toBe(true);

    const l1Stall = merchant.sign({
      kind: NOSTR_KINDS.MERCHANT_STALL,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'l1-stall'],
        ['name', 'On-Chain Stall'],
        ['rail', 'xsl-l1'],
      ],
      content: 'Accepts on-chain with per-order addresses.',
    });
    const l1StallRes = await mClient.publish(l1Stall);
    expect(l1StallRes[2]).toBe(true);

    // Unsupported payment rail rejected at relay gate
    const badRailListing = merchant.sign({
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'bad-rail-listing'],
        ['title', 'Bad Rail Listing'],
        ['price', '5', 'XSL'],
        ['price_grains', '500000000'],
        ['type', 'physical'],
        ['category', 'hardware-electronics'],
        ['rail', 'btc-ln'],
      ],
      content: 'Unsupported rail.',
    });
    const badRailRes = await mClient.publish(badRailListing);
    expect(badRailRes[2]).toBe(false);
    expect(badRailRes[3]).toContain('unsupported payment rail');

    // Static xsl_address tags strictly rejected on both stalls (30017) & listings (30402) to prevent address reuse
    const staticAddr = formatAddressBech32m('mainnet', 1, '55'.repeat(32))!;
    const staticAddrListing = merchant.sign({
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'static-addr-listing'],
        ['title', 'Static Address Listing'],
        ['price', '5', 'XSL'],
        ['price_grains', '500000000'],
        ['type', 'physical'],
        ['category', 'hardware-electronics'],
        ['rail', 'xsl-l1'],
        ['xsl_address', staticAddr],
      ],
      content: 'Attempting to publish static address.',
    });
    const staticAddrListingRes = await mClient.publish(staticAddrListing);
    expect(staticAddrListingRes[2]).toBe(false);
    expect(staticAddrListingRes[3]).toContain('static xsl_address');

    const staticAddrStall = merchant.sign({
      kind: NOSTR_KINDS.MERCHANT_STALL,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'static-addr-stall'],
        ['name', 'Static Address Stall'],
        ['rail', 'xsl-l1'],
        ['xsl_address', staticAddr],
      ],
      content: 'Attempting static address on stall.',
    });
    const staticAddrStallRes = await mClient.publish(staticAddrStall);
    expect(staticAddrStallRes[2]).toBe(false);
    expect(staticAddrStallRes[3]).toContain('static xsl_address');

    // Valid kind: 30403 privacy-preserving receipt accepted
    const cleanReceipt = buyer.sign(
      buildOrderReceiptTemplate({
        orderId: 'order-1001',
        counterpartyPubkey: merchant.pk,
        listingAddress: coord,
        role: 'buyer',
      }),
    );
    expect((await bClient.publish(cleanReceipt))[2]).toBe(true);

    // Receipt leaking private payment tags or non-empty content rejected
    const leakyTagsReceipt = buyer.sign({
      kind: NOSTR_KINDS.ORDER_RECEIPT,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'order-1002'],
        ['p', merchant.pk],
        ['a', coord],
        ['role', 'buyer'],
        ['outcome', 'completed'],
        ['txid', 'a'.repeat(64)],
      ],
      content: '',
    });
    const leakyTagRes = await bClient.publish(leakyTagsReceipt);
    expect(leakyTagRes[2]).toBe(false);
    expect(String(leakyTagRes[3])).toContain('forbids private tag');

    const leakyAmountReceipt = buyer.sign({
      kind: NOSTR_KINDS.ORDER_RECEIPT,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'order-1003'],
        ['p', merchant.pk],
        ['a', coord],
        ['role', 'buyer'],
        ['outcome', 'completed'],
        ['amount', '50000000'],
      ],
      content: '',
    });
    expect((await bClient.publish(leakyAmountReceipt))[2]).toBe(false);

    const leakyEcashReceipt = buyer.sign({
      kind: NOSTR_KINDS.ORDER_RECEIPT,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'order-1004'],
        ['p', merchant.pk],
        ['a', coord],
        ['role', 'buyer'],
        ['outcome', 'completed'],
        ['custom', 'scashAeyJ2IjoxfQ'],
      ],
      content: '',
    });
    expect((await bClient.publish(leakyEcashReceipt))[2]).toBe(false);

    const nonEmptyContentReceipt = buyer.sign({
      kind: NOSTR_KINDS.ORDER_RECEIPT,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'order-1005'],
        ['p', merchant.pk],
        ['a', coord],
        ['role', 'buyer'],
        ['outcome', 'completed'],
      ],
      content: 'Paid 5 XSL to xsl1p...',
    });
    expect((await bClient.publish(nonEmptyContentReceipt))[2]).toBe(false);

    // Valid review (30404) & review reply (30405) accepted; malformed rejected
    const review = buyer.sign(
      buildReviewTemplate({
        orderId: 'order-1001',
        merchantPubkey: merchant.pk,
        listingAddress: coord,
        rating: 5,
        tags: ['clean-code', 'responsive'],
        content: 'Thorough audit delivered ahead of schedule.',
      }),
    );
    expect((await bClient.publish(review))[2]).toBe(true);

    const badReview = buyer.sign({
      kind: NOSTR_KINDS.REVIEW,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', 'rev-bad'],
        ['p', merchant.pk],
        ['rating', '99'],
      ],
      content: 'Invalid rating',
    });
    expect((await bClient.publish(badReview))[2]).toBe(false);

    const reply = merchant.sign(
      buildReviewReplyTemplate({
        reviewEventId: review.id,
        reviewerPubkey: buyer.pk,
        listingAddress: coord,
        content: 'Thank you for the smooth XSL settlement!',
      }),
    );
    expect((await mClient.publish(reply))[2]).toBe(true);
  });

  it('enforces rate limiting, blockedPubkeys, writeAllowlistPubkeys, and optional requireNip70', async () => {
    const allowedUser = createTestUser();
    const blockedUser = createTestUser();
    const outsiderUser = createTestUser();
    let fakeNowMs = Date.now();

    const h = await createHarness({
      blockedPubkeys: [blockedUser.npub],
      writeAllowlistPubkeys: [allowedUser.npub, blockedUser.pk],
      rateLimitPerMin: 2,
      requireNip70: true,
      nowMs: () => fakeNowMs,
    });

    const { client: cAllowed, challenge: ch1 } = await h.connect();
    await cAllowed.authenticate(allowedUser, h.wsUrl, ch1);

    const { client: cBlocked, challenge: ch2 } = await h.connect();
    await cBlocked.authenticate(blockedUser, h.wsUrl, ch2);

    const { client: cOutsider, challenge: ch3 } = await h.connect();
    await cOutsider.authenticate(outsiderUser, h.wsUrl, ch3);

    const mkListing = (user: TestUser, slug: string, protect: boolean) =>
      user.sign(
        buildListingTemplate({
          slug,
          title: `Listing ${slug}`,
          description: 'Description',
          listingType: 'digital',
          category: 'digital-downloads',
          priceGrains: 50_000_000,
          acceptedRails: ['xsl-ecash'],
          protect,
          createdAt: Math.floor(fakeNowMs / 1000),
        }),
      );

    // Blocked pubkey rejected (both public write and 1059)
    const blockedRes = await cBlocked.publish(mkListing(blockedUser, 'blocked-1', true));
    expect(blockedRes[2]).toBe(false);
    expect(blockedRes[3]).toBe(PUBKEY_BLOCKED_MESSAGE);

    const blockedWrap = createTestUser().sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: Math.floor(fakeNowMs / 1000) - 10,
      tags: [['p', allowedUser.pk]],
      content: 'blocked-wrap',
    });
    expect((await cBlocked.publish(blockedWrap))[3]).toBe(PUBKEY_BLOCKED_MESSAGE);

    // Non-allowlisted pubkey rejected on write, still allowed to read publicly
    const outsiderRes = await cOutsider.publish(mkListing(outsiderUser, 'out-1', true));
    expect(outsiderRes[2]).toBe(false);
    expect(outsiderRes[3]).toBe(WRITE_ALLOWLIST_MESSAGE);
    expect(await cOutsider.query('out-read', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);

    // requireNip70: missing "-" tag rejected on non-1059
    const unprotectedRes = await cAllowed.publish(mkListing(allowedUser, 'no-nip70', false));
    expect(unprotectedRes[2]).toBe(false);
    expect(unprotectedRes[3]).toBe(NIP70_REQUIRED_MESSAGE);

    // Rate limit: 2 events permitted in sliding window, 3rd rejected
    expect((await cAllowed.publish(mkListing(allowedUser, 'ok-1', true)))[2]).toBe(true);
    expect((await cAllowed.publish(mkListing(allowedUser, 'ok-2', true)))[2]).toBe(true);
    const rateLimited = await cAllowed.publish(mkListing(allowedUser, 'ok-3', true));
    expect(rateLimited[2]).toBe(false);
    expect(rateLimited[3]).toBe(RATE_LIMITED_MESSAGE);

    // Advance sliding window by 61s -> writes succeed again
    fakeNowMs += 61_000;
    expect((await cAllowed.publish(mkListing(allowedUser, 'ok-3-after', true)))[2]).toBe(true);
  });

  it('serves NIP-11 relay metadata on GET / and GET /ws when Accept: application/nostr+json', async () => {
    const h = await createHarness({
      relayName: 'Scruple Marketplace Test Relay',
      relayContact: 'ops@scruple.money',
    });

    for (const path of ['/', '/ws']) {
      const res = await fetch(`${h.httpBaseUrl}${path}`, {
        headers: { Accept: 'application/nostr+json' },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/nostr+json');
      const doc = (await res.json()) as Record<string, unknown>;
      expect(doc.name).toBe('Scruple Marketplace Test Relay');
      expect(doc.contact).toBe('ops@scruple.money');
      expect(doc.supported_nips).toEqual([...SUPPORTED_NIPS]);
      expect(doc.blossom_url).toBe('https://marketplace.scruple.money/media');
      const limitation = doc.limitation as Record<string, unknown>;
      expect(limitation.auth_required).toBe(false);
      expect(limitation.payment_required).toBe(false);
      expect(limitation.restricted_writes).toBe(true);
    }

    // Standard HTML GET falls through (returns 404 from test harness fallback)
    const htmlRes = await fetch(`${h.httpBaseUrl}/`, {
      headers: { Accept: 'text/html' },
    });
    expect(htmlRes.status).toBe(404);
  });

  it('holds new listings in pending by default (zero auto-posting) and publishes live only upon admin approval', async () => {
    const admin = createTestUser();
    const merchant = createTestUser();
    const h = await createHarness({
      adminPubkeys: [admin.npub],
    });
    expect(h.module.relay.isAdminPubkey(admin.pk)).toBe(true);
    expect(h.module.relay.isAdminPubkey(merchant.pk)).toBe(false);

    // Public reader subscribes to listings before publication
    const { client: reader } = await h.connect();
    expect(await reader.query('pub-listings', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);

    const { client: writer, challenge } = await h.connect();
    await writer.authenticate(merchant, h.wsUrl, challenge);

    const listing = merchant.sign(
      buildListingTemplate({
        slug: 'quantum-signer-v1',
        title: 'Quantum Cold Vault Signer',
        summary: 'Air-gapped SQIsign signer',
        description: 'Requires manual admin approval before appearing anywhere.',
        listingType: 'physical',
        category: 'hardware-electronics',
        priceGrains: 420_000_000,
        acceptedRails: ['xsl-ecash'],
        stock: 3,
        tags: ['sqisign', 'vault'],
      }),
    );

    // 1. Relay accepts into moderation queue with machine-readable pending-review OK message
    const ok = await writer.publish(listing);
    expect(ok).toEqual(['OK', listing.id, true, PENDING_REVIEW_OK_MESSAGE]);

    // 2. Zero live fanout to public subscribers
    await reader.expectNoMessage((m) => m[0] === 'EVENT' && m[1] === 'pub-listings');

    // 3. Hidden from public REQ, ID lookup REQ, NIP-50 search, events_fts, and activeListings count
    expect(await reader.query('req-all', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);
    expect(await reader.query('req-id', { ids: [listing.id] })).toEqual([]);
    expect(
      await reader.query('req-search', { kinds: [NOSTR_KINDS.LISTING], search: 'quantum' }),
    ).toEqual([]);
    const ftsRows = h.db
      .prepare('SELECT COUNT(*) AS cnt FROM events_fts WHERE event_id = ?')
      .get(listing.id) as { cnt: number };
    expect(Number(ftsRows.cnt)).toBe(0);
    expect(h.module.getStats().activeListings).toBe(0);

    // 4. Visible in admin moderation queue & author's own submissions
    const queue = h.module.eventStore.listModerationQueue({ status: 'pending' });
    expect(queue.total).toBe(1);
    expect(queue.items[0].eventId).toBe(listing.id);
    expect(queue.items[0].moderationStatus).toBe('pending');
    expect(queue.items[0].parsedListing?.title).toBe('Quantum Cold Vault Signer');

    const submissions = h.module.eventStore.getAuthorSubmissions(merchant.pk);
    expect(submissions).toHaveLength(1);
    expect(submissions[0].eventId).toBe(listing.id);
    expect(submissions[0].moderationStatus).toBe('pending');

    const countsBefore = h.module.eventStore.countByModerationStatus();
    expect(countsBefore.listings.pending).toBe(1);
    expect(countsBefore.listings.approved).toBe(0);
    expect(countsBefore.activeApprovedListings).toBe(0);

    // 5. Admin approves -> indexed in FTS5, visible to REQ & NIP-50, and broadcast live
    const approved = h.module.eventStore.setModerationStatus(listing.id, 'approved', {
      moderatedBy: admin.pk,
      reason: 'Verified hardware photos and pricing',
    });
    expect(approved).not.toBeNull();
    expect(approved?.previousStatus).toBe('pending');
    expect(approved?.newStatus).toBe('approved');
    h.module.publishApprovedEvent(approved!.event);

    const liveEvent = await reader.nextMessage(
      (m) => m[0] === 'EVENT' && m[1] === 'pub-listings',
    );
    expect((liveEvent[2] as NostrEvent).id).toBe(listing.id);

    expect((await reader.query('req-after', { kinds: [NOSTR_KINDS.LISTING] })).map((e) => e.id)).toEqual([
      listing.id,
    ]);
    expect(
      (await reader.query('search-after', { kinds: [NOSTR_KINDS.LISTING], search: 'quantum' })).map(
        (e) => e.id,
      ),
    ).toEqual([listing.id]);
    expect(h.module.getStats().activeListings).toBe(1);

    // 6. Admin rejects/removes -> immediately hidden from REQ, search, and activeListings
    const removed = h.module.eventStore.setModerationStatus(listing.id, 'rejected', {
      moderatedBy: admin.pk,
      reason: 'Missing shipping policy details',
    });
    expect(removed?.previousStatus).toBe('approved');
    expect(removed?.newStatus).toBe('rejected');
    expect(await reader.query('req-removed', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);
    expect(
      await reader.query('search-removed', { kinds: [NOSTR_KINDS.LISTING], search: 'quantum' }),
    ).toEqual([]);
    expect(h.module.getStats().activeListings).toBe(0);
    expect(h.module.eventStore.getAuthorSubmissions(merchant.pk)[0].moderationReason).toBe(
      'Missing shipping policy details',
    );
  });

  it('allows safe paused/sold status updates on approved listings while sending substantive edits back to pending', async () => {
    const admin = createTestUser();
    const merchant = createTestUser();
    const h = await createHarness();
    const now = Math.floor(Date.now() / 1000);

    const { client: reader } = await h.connect();
    await reader.query('live', { kinds: [NOSTR_KINDS.LISTING] });

    const { client: writer, challenge } = await h.connect();
    await writer.authenticate(merchant, h.wsUrl, challenge);

    const baseInput = {
      slug: 'copper-scale',
      title: 'Precision Apothecary Scale',
      summary: 'Hand-calibrated brass balance',
      description: 'Includes 20-grain scruple reference weights.',
      listingType: 'physical' as const,
      category: 'home-goods',
      priceGrains: 180_000_000,
      acceptedRails: ['xsl-ecash'] as const,
      stock: 4,
      condition: 'handmade' as const,
      images: ['/media/' + 'a'.repeat(64) + '.png'],
      specs: [{ label: 'Material', value: 'Solid Brass' }],
      tags: ['apothecary', 'brass'],
    };

    // 1. Brand new listing starts pending (even if submitted as paused)
    const initial = merchant.sign(
      buildListingTemplate({ ...baseInput, status: 'active', createdAt: now - 100 }),
    );
    expect(await writer.publish(initial)).toEqual(['OK', initial.id, true, PENDING_REVIEW_OK_MESSAGE]);

    // Admin approves initial listing
    const approved = h.module.eventStore.setModerationStatus(initial.id, 'approved', {
      moderatedBy: admin.pk,
    });
    expect(approved?.newStatus).toBe('approved');
    expect(h.module.getStats().activeListings).toBe(1);

    // 2. Merchant sets ONLY status='paused' -> stays approved & broadcasts immediately
    const paused = merchant.sign(
      buildListingTemplate({ ...baseInput, status: 'paused', createdAt: now - 80 }),
    );
    expect(await writer.publish(paused)).toEqual(['OK', paused.id, true, '']);
    const livePaused = await reader.nextMessage((m) => m[0] === 'EVENT' && m[1] === 'live');
    expect((livePaused[2] as NostrEvent).id).toBe(paused.id);
    expect(h.module.getStats().activeListings).toBe(0);
    expect(h.module.eventStore.getEventWithModeration(paused.id)?.moderationStatus).toBe('approved');

    // 3. Merchant sets ONLY status='sold' (and stock=0) -> stays approved
    const sold = merchant.sign(
      buildListingTemplate({ ...baseInput, status: 'sold', stock: 0, createdAt: now - 60 }),
    );
    expect(await writer.publish(sold)).toEqual(['OK', sold.id, true, '']);
    const liveSold = await reader.nextMessage((m) => m[0] === 'EVENT' && m[1] === 'live');
    expect((liveSold[2] as NostrEvent).id).toBe(sold.id);
    expect(h.module.eventStore.getEventWithModeration(sold.id)?.moderationStatus).toBe('approved');

    // 4. Attempting to sneak a title/content change alongside status='paused' -> forced back to pending!
    const sneakyEdit = merchant.sign(
      buildListingTemplate({
        ...baseInput,
        title: 'Sneaky Spam Redirect Title',
        status: 'paused',
        createdAt: now - 40,
      }),
    );
    expect(await writer.publish(sneakyEdit)).toEqual([
      'OK',
      sneakyEdit.id,
      true,
      PENDING_REVIEW_OK_MESSAGE,
    ]);
    await reader.expectNoMessage((m) => m[0] === 'EVENT' && m[1] === 'live');
    // Old approved FTS5 entry was removed and new sneaky edit is hidden from public REQ & search
    expect(await reader.query('after-sneaky', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);
    expect(await reader.query('search-sneaky-old', { search: 'Apothecary' })).toEqual([]);
    expect(await reader.query('search-sneaky-new', { search: 'Sneaky' })).toEqual([]);

    // 5. Re-approve and then test substantive price edit -> forced back to pending
    h.module.eventStore.setModerationStatus(sneakyEdit.id, 'approved', { moderatedBy: admin.pk });
    const priceEdit = merchant.sign(
      buildListingTemplate({
        ...baseInput,
        title: 'Sneaky Spam Redirect Title',
        priceGrains: 999_000_000,
        status: 'active',
        createdAt: now - 20,
      }),
    );
    expect(await writer.publish(priceEdit)).toEqual([
      'OK',
      priceEdit.id,
      true,
      PENDING_REVIEW_OK_MESSAGE,
    ]);
    expect(await reader.query('after-price-edit', { kinds: [NOSTR_KINDS.LISTING] })).toEqual([]);
  });

  it('respects dynamic policy toggles for stalls/reviews, strictly isolates kind 1059 from moderation APIs, and enforces dynamic blocked_pubkeys', async () => {
    const admin = createTestUser();
    const merchant = createTestUser();
    const buyer = createTestUser();
    const h = await createHarness();
    const now = Math.floor(Date.now() / 1000);

    const { client: mClient, challenge: mCh } = await h.connect();
    await mClient.authenticate(merchant, h.wsUrl, mCh);
    const { client: bClient, challenge: bCh } = await h.connect();
    await bClient.authenticate(buyer, h.wsUrl, bCh);

    // 1. Default policy auto-approves stalls (stallsRequireApproval: false)
    const stall1 = merchant.sign(
      buildStallTemplate({
        stallId: 'main',
        name: 'Archival Goods',
        createdAt: now - 50,
      }),
    );
    expect(await mClient.publish(stall1)).toEqual(['OK', stall1.id, true, '']);

    // 2. Toggle stalls & reviews to require approval
    setModerationPolicy(h.db, {
      stallsRequireApproval: true,
      reviewsRequireApproval: true,
    });

    const stall2 = merchant.sign(
      buildStallTemplate({
        stallId: 'second',
        name: 'Pending Stall',
        createdAt: now - 40,
      }),
    );
    expect(await mClient.publish(stall2)).toEqual(['OK', stall2.id, true, PENDING_REVIEW_OK_MESSAGE]);

    const review = buyer.sign(
      buildReviewTemplate({
        reviewId: 'rev-pending-1',
        merchantPubkey: merchant.pk,
        rating: 5,
        content: 'Great merchant awaiting review approval',
        createdAt: now - 30,
      }),
    );
    expect(await bClient.publish(review)).toEqual(['OK', review.id, true, PENDING_REVIEW_OK_MESSAGE]);
    expect(await bClient.query('check-rev', { kinds: [NOSTR_KINDS.REVIEW] })).toEqual([]);

    // 3. Explicit seeder override stores listing as approved immediately
    const seededListing = merchant.sign(
      buildListingTemplate({
        slug: 'seeded-item',
        title: 'Seeded Approved Artifact',
        description: 'Pre-approved catalog item.',
        listingType: 'physical',
        category: 'art-collectibles',
        priceGrains: 100_000_000,
        acceptedRails: ['xsl-ecash'],
        createdAt: now - 25,
      }),
    );
    const seedRes = h.module.eventStore.saveEvent(seededListing, {
      initialModerationStatus: 'approved',
      moderatedBy: 'seeder',
    });
    expect(seedRes.status).toBe('stored');
    if (seedRes.status === 'stored') {
      expect(seedRes.moderationStatus).toBe('approved');
    }
    expect(
      (await bClient.query('search-seeded', { search: 'Artifact' })).map((e) => e.id),
    ).toEqual([seededListing.id]);

    // 4. Kind 1059 gift wraps are STRICTLY excluded from all moderation APIs
    const giftWrap = createTestUser().sign({
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: now - 20,
      tags: [['p', merchant.pk]],
      content: 'private-encrypted-order-never-in-moderation-queue',
    });
    expect((await bClient.publish(giftWrap))[2]).toBe(true);

    const allQueue = h.module.eventStore.listModerationQueue({ status: 'all' });
    expect(allQueue.items.some((i) => i.kind === NOSTR_KINDS.GIFT_WRAP)).toBe(false);
    expect(h.module.eventStore.listModerationQueue({ kinds: [NOSTR_KINDS.GIFT_WRAP] })).toEqual({
      items: [],
      total: 0,
    });
    expect(h.module.eventStore.getEventWithModeration(giftWrap.id)).toBeNull();
    expect(
      h.module.eventStore.setModerationStatus(giftWrap.id, 'removed', { moderatedBy: admin.pk }),
    ).toBeNull();
    expect(
      h.module.eventStore.getAuthorSubmissions(giftWrap.pubkey, [NOSTR_KINDS.GIFT_WRAP]),
    ).toEqual([]);

    // Search & npub filter on moderation queue finds pending items even though they are not in FTS5
    const queueSearch = h.module.eventStore.listModerationQueue({
      status: 'pending',
      pubkey: merchant.npub,
      search: 'pending stall',
    });
    expect(queueSearch.total).toBe(1);
    expect(queueSearch.items[0].eventId).toBe(stall2.id);

    // 5. Dynamic SQLite blocked_pubkeys enforcement (live without restart) + removeEventsByPubkey
    upsertBlockedPubkey(h.db, {
      pubkey: merchant.pk,
      reason: 'Fraudulent merchant',
      blockedBy: admin.pk,
    });

    const blockedListing = merchant.sign(
      buildListingTemplate({
        slug: 'after-ban',
        title: 'Blocked Listing Attempt',
        description: 'Should be rejected immediately.',
        listingType: 'digital',
        category: 'digital-downloads',
        priceGrains: 10_000_000,
        acceptedRails: ['xsl-ecash'],
        createdAt: now - 10,
      }),
    );
    expect(await mClient.publish(blockedListing)).toEqual([
      'OK',
      blockedListing.id,
      false,
      PUBKEY_BLOCKED_MESSAGE,
    ]);

    const removedCount = h.module.eventStore.removeEventsByPubkey(merchant.pk, {
      moderatedBy: admin.pk,
      reason: 'Merchant banned',
    });
    expect(removedCount).toBe(3); // stall1, stall2, seededListing
    expect(await bClient.query('after-remove-search', { search: 'Artifact' })).toEqual([]);
    // Gift wrap remains untouched in events table
    expect(h.module.eventStore.getEventById(giftWrap.id)?.id).toBe(giftWrap.id);

    // Unban restores write capability immediately
    removeBlockedPubkey(h.db, merchant.pk);
    const unbannedRes = await mClient.publish(blockedListing);
    expect(unbannedRes).toEqual(['OK', blockedListing.id, true, PENDING_REVIEW_OK_MESSAGE]);
  });
});
