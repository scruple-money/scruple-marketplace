import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { verifyEvent } from 'nostr-tools';
import {
  DEFAULT_DM_DISCOVERY_RELAYS,
  encodeScashToken,
  listingAddressTag,
  NOSTR_KINDS,
  reduceOrderTimeline,
  type NostrEvent,
  type OrderStepPayload,
} from '@scruple-marketplace/shared';
import { DmRelayClient } from '../src/lib/dm-relays';
import { unwrapGiftWrap } from '../src/lib/nip59';
import { LocalKeySigner, type NostrSigner } from '../src/lib/signer';

interface MockRelayServer {
  url: string;
  receivedEvents: NostrEvent[];
  receivedAuthPubkeys: string[];
  close: () => Promise<void>;
}

async function startMockNostrRelay(options?: {
  storedEvents?: NostrEvent[];
  requireAuthOnWrite?: boolean;
}): Promise<MockRelayServer> {
  const storedEvents = options?.storedEvents ?? [];
  const requireAuthOnWrite = Boolean(options?.requireAuthOnWrite);
  const receivedEvents: NostrEvent[] = [];
  const receivedAuthPubkeys: string[] = [];

  const server: HttpServer = createServer();
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws: WebSocket) => {
    const challenge = 'chal-' + Math.random().toString(36).slice(2);
    const authedPubkeys = new Set<string>();
    if (requireAuthOnWrite) {
      ws.send(JSON.stringify(['AUTH', challenge]));
    }

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as unknown[];
      if (!Array.isArray(msg) || typeof msg[0] !== 'string') return;
      const [verb] = msg;

      if (verb === 'REQ' && typeof msg[1] === 'string') {
        const subId = msg[1];
        const filter = (msg[2] ?? {}) as { kinds?: number[]; authors?: string[] };
        for (const ev of storedEvents) {
          if (filter.kinds && !filter.kinds.includes(ev.kind)) continue;
          if (filter.authors && !filter.authors.includes(ev.pubkey)) continue;
          ws.send(JSON.stringify(['EVENT', subId, ev]));
        }
        ws.send(JSON.stringify(['EOSE', subId]));
        return;
      }

      if (verb === 'AUTH' && msg[1] && typeof msg[1] === 'object') {
        const authEv = msg[1] as NostrEvent;
        if (authEv.kind === NOSTR_KINDS.AUTH && verifyEvent(authEv)) {
          authedPubkeys.add(authEv.pubkey);
          receivedAuthPubkeys.push(authEv.pubkey);
          ws.send(JSON.stringify(['OK', authEv.id, true, '']));
        } else {
          ws.send(JSON.stringify(['OK', authEv.id ?? '', false, 'invalid: bad auth']));
        }
        return;
      }

      if (verb === 'EVENT' && msg[1] && typeof msg[1] === 'object') {
        const ev = msg[1] as NostrEvent;
        if (requireAuthOnWrite && authedPubkeys.size === 0) {
          ws.send(JSON.stringify(['AUTH', challenge]));
          ws.send(JSON.stringify(['OK', ev.id, false, 'auth-required: authenticate first']));
          return;
        }
        receivedEvents.push(ev);
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  return {
    url: `ws://127.0.0.1:${port}`,
    receivedEvents,
    receivedAuthPubkeys,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const activeMockRelays: MockRelayServer[] = [];
const activeClients: DmRelayClient[] = [];

afterEach(async () => {
  while (activeClients.length > 0) {
    activeClients.pop()!.destroy();
  }
  while (activeMockRelays.length > 0) {
    await activeMockRelays.pop()!.close();
  }
});

describe('DmRelayClient (NIP-17 kind: 10050 discovery & gift-wrap delivery)', () => {
  it('defaults to Damus, Primal, nos.lol, Coracle Indexer, and Ditto as discovery relays', () => {
    const client = new DmRelayClient();
    activeClients.push(client);
    expect(client.getDiscoveryRelays()).toEqual([
      'wss://relay.damus.io',
      'wss://relay.primal.net',
      'wss://nos.lol',
      'wss://indexer.coracle.social',
      'wss://relay.ditto.pub',
    ]);
    expect(client.getDiscoveryRelays()).toEqual([...DEFAULT_DM_DISCOVERY_RELAYS]);
  });

  it('discovers newest verified kind: 10050 DM relays, caches hits/misses, and deduplicates in-flight queries', async () => {
    const merchant = LocalKeySigner.generate();
    const merchantPk = await merchant.getPublicKey();
    const attacker = LocalKeySigner.generate();
    let now = 1_700_000_000_000;

    const olderList = await merchant.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_100,
      tags: [['relay', 'wss://old.dm.example']],
      content: '',
    });
    const newerList = await merchant.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_500,
      tags: [
        ['relay', 'wss://inbox.nostr.wine/'],
        ['relay', 'wss://auth.nostr1.com'],
      ],
      content: '',
    });
    const forgedNewer: NostrEvent = {
      ...newerList,
      created_at: 1_700_000_999,
      tags: [['relay', 'wss://forged.attacker.example']],
    };
    const otherAuthor = await attacker.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_999,
      tags: [['relay', 'wss://other-author.example']],
      content: '',
    });

    const queryEvents = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return [olderList, forgedNewer, otherAuthor, newerList];
    });

    const client = new DmRelayClient({
      queryEvents,
      hitTtlMs: 60_000,
      missTtlMs: 10_000,
      nowMs: () => now,
    });
    activeClients.push(client);

    // Two concurrent discoveries coalesce into a single query
    const [r1, r2] = await Promise.all([
      client.discoverDmRelays(merchantPk),
      client.discoverDmRelays(merchantPk),
    ]);
    expect(queryEvents).toHaveBeenCalledTimes(1);
    expect(queryEvents).toHaveBeenCalledWith([...DEFAULT_DM_DISCOVERY_RELAYS], {
      kinds: [NOSTR_KINDS.DM_RELAY_LIST],
      authors: [merchantPk],
    });
    expect(r1).toEqual(['wss://inbox.nostr.wine', 'wss://auth.nostr1.com']);
    expect(r2).toEqual(['wss://inbox.nostr.wine', 'wss://auth.nostr1.com']);

    // Within TTL uses cache
    now += 30_000;
    const r3 = await client.discoverDmRelays(merchantPk);
    expect(r3).toEqual(['wss://inbox.nostr.wine', 'wss://auth.nostr1.com']);
    expect(queryEvents).toHaveBeenCalledTimes(1);

    // After hit TTL expires, re-queries
    now += 35_000;
    await client.discoverDmRelays(merchantPk);
    expect(queryEvents).toHaveBeenCalledTimes(2);
  });

  it('skips signing completely when recipient has no published kind: 10050 DM relays', async () => {
    const buyer = LocalKeySigner.generate();
    const merchant = LocalKeySigner.generate();
    const buyerPk = await buyer.getPublicKey();
    const merchantPk = await merchant.getPublicKey();

    const spySigner: NostrSigner = {
      mode: buyer.mode,
      supportsNip44: true,
      getPublicKey: () => buyer.getPublicKey(),
      signEvent: vi.fn((tmpl) => buyer.signEvent(tmpl)),
      nip44Encrypt: vi.fn((pk, pt) => buyer.nip44Encrypt(pk, pt)),
      nip44Decrypt: (pk, ct) => buyer.nip44Decrypt(pk, ct),
      disconnect: () => buyer.disconnect(),
    };

    const publishEvent = vi.fn(async () => ({ deliveredRelays: [], failedRelays: [] }));
    const client = new DmRelayClient({
      queryEvents: async () => [],
      publishEvent,
    });
    activeClients.push(client);

    const res = await client.sendNip17Notification({
      signer: spySigner,
      senderPubkey: buyerPk,
      recipientPubkey: merchantPk,
      content: 'Order update',
    });

    expect(res.status).toBe('no_dm_relays');
    expect(spySigner.signEvent).not.toHaveBeenCalled();
    expect(spySigner.nip44Encrypt).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('delivers NIP-17 DMs on order status updates, handles partial relay failures, and skips order_note', async () => {
    const buyer = LocalKeySigner.generate();
    const merchant = LocalKeySigner.generate();
    const buyerPk = await buyer.getPublicKey();
    const merchantPk = await merchant.getPublicKey();
    const listingAddr = listingAddressTag(merchantPk, 'cold-signer');

    const merchantDmList = await merchant.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_000,
      tags: [
        ['relay', 'wss://dm-a.example.com'],
        ['relay', 'wss://dm-b.example.com'],
      ],
      content: '',
    });
    const buyerDmList = await buyer.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_000,
      tags: [['relay', 'wss://buyer-dm.example.com']],
      content: '',
    });

    const published: Array<{ relays: string[]; event: NostrEvent }> = [];
    const client = new DmRelayClient({
      queryEvents: async (_relays, filter) => {
        if (filter.authors.includes(merchantPk)) return [merchantDmList];
        if (filter.authors.includes(buyerPk)) return [buyerDmList];
        return [];
      },
      publishEvent: async (relays, event) => {
        published.push({ relays, event });
        // Simulate partial failure when publishing to 2 merchant relays
        if (relays.length === 2) {
          return {
            deliveredRelays: [relays[0]!],
            failedRelays: [{ url: relays[1]!, reason: 'timeout' }],
          };
        }
        return { deliveredRelays: relays, failedRelays: [] };
      },
    });
    activeClients.push(client);

    // 1. Buyer places order -> Merchant notified on merchant's DM relays
    const createdPayload: OrderStepPayload = {
      type: 'order_created',
      orderId: 'ord-nip17-1',
      listingAddress: listingAddr,
      listingSlug: 'cold-signer',
      listingTitle: 'Air-Gapped Cold Signer',
      listingType: 'physical',
      merchantPubkey: merchantPk,
      quantity: 1,
      unitPriceGrains: 150_000_000,
      shippingGrains: 10_000_000,
      totalGrains: 160_000_000,
      rail: 'xsl-ecash',
      shippingAddress: {
        recipientName: 'Satoshi',
        line1: '123 Secret Street',
        city: 'Zurich',
        postalCode: '8001',
        country: 'CH',
      },
    };
    const createRes = await client.notifyOrderStatusUpdate({
      signer: buyer,
      senderPubkey: buyerPk,
      counterpartyPubkey: merchantPk,
      payload: createdPayload,
      publicOrigin: 'https://marketplace.scruple.money',
      createdAt: 1_700_001_000,
    });
    expect(createRes).not.toBeNull();
    expect(createRes?.status).toBe('sent');
    expect(createRes?.recipientPubkey).toBe(merchantPk);
    expect(createRes?.deliveredRelays).toEqual(['wss://dm-a.example.com']);
    expect(createRes?.failedRelays).toEqual([
      { url: 'wss://dm-b.example.com', reason: 'timeout' },
    ]);
    expect(published).toHaveLength(1);
    expect(published[0]!.relays).toEqual(['wss://dm-a.example.com', 'wss://dm-b.example.com']);

    const unwrappedForMerchant = await unwrapGiftWrap(merchant, published[0]!.event, merchantPk);
    expect(unwrappedForMerchant.kind).toBe('dm');
    if (unwrappedForMerchant.kind === 'dm') {
      expect(unwrappedForMerchant.message.senderPubkey).toBe(buyerPk);
      expect(unwrappedForMerchant.message.content).toContain('Air-Gapped Cold Signer');
      expect(unwrappedForMerchant.message.content).toContain('1.6 XSL');
      expect(unwrappedForMerchant.message.content).not.toContain('123 Secret Street');
    }

    const order = reduceOrderTimeline(
      [{ id: 's1', senderPubkey: buyerPk, createdAt: 1_700_001_000, payload: createdPayload }],
      merchantPk,
    )!;

    // 2. Merchant fulfills order -> Buyer notified on buyer's DM relay
    const fulfillRes = await client.notifyOrderStatusUpdate({
      signer: merchant,
      senderPubkey: merchantPk,
      counterpartyPubkey: buyerPk,
      payload: {
        type: 'order_fulfilled',
        orderId: 'ord-nip17-1',
        carrier: 'FedEx',
        trackingNumber: 'FX-987654',
      },
      order,
      publicOrigin: 'https://marketplace.scruple.money',
      createdAt: 1_700_002_000,
    });
    expect(fulfillRes?.status).toBe('sent');
    expect(fulfillRes?.recipientPubkey).toBe(buyerPk);
    expect(fulfillRes?.deliveredRelays).toEqual(['wss://buyer-dm.example.com']);
    const unwrappedForBuyer = await unwrapGiftWrap(buyer, published[1]!.event, buyerPk);
    expect(unwrappedForBuyer.kind).toBe('dm');
    if (unwrappedForBuyer.kind === 'dm') {
      expect(unwrappedForBuyer.message.senderPubkey).toBe(merchantPk);
      expect(unwrappedForBuyer.message.content).toContain('Order Fulfilled');
      expect(unwrappedForBuyer.message.content).toContain('FedEx');
      expect(unwrappedForBuyer.message.content).toContain('FX-987654');
    }

    // 3. Buyer sends eCash payment -> Merchant notified WITHOUT leaking scashA... token
    const token = encodeScashToken({
      fedId: '12'.repeat(32),
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [{ treeId: 0, leafIndex: 1, amount: 160_000_000n, secret: new Uint8Array(32).fill(5) }],
    });
    const payRes = await client.notifyOrderStatusUpdate({
      signer: buyer,
      senderPubkey: buyerPk,
      counterpartyPubkey: merchantPk,
      payload: {
        type: 'payment_sent',
        orderId: 'ord-nip17-1',
        rail: 'xsl-ecash',
        amountGrains: 160_000_000,
        ecashToken: token,
      },
      order,
      publicOrigin: 'https://marketplace.scruple.money',
    });
    expect(payRes?.status).toBe('sent');
    const unwrappedPayment = await unwrapGiftWrap(merchant, published[2]!.event, merchantPk);
    expect(unwrappedPayment.kind).toBe('dm');
    if (unwrappedPayment.kind === 'dm') {
      expect(unwrappedPayment.message.content).toContain('Payment Sent');
      expect(unwrappedPayment.message.content).not.toContain('scashA');
    }

    // 4. order_note does NOT trigger any NIP-17 DM
    const noteRes = await client.notifyOrderStatusUpdate({
      signer: buyer,
      senderPubkey: buyerPk,
      counterpartyPubkey: merchantPk,
      payload: { type: 'order_note', orderId: 'ord-nip17-1', text: 'Just checking in' },
      order,
    });
    expect(noteRes).toBeNull();
    expect(published).toHaveLength(3);
  });

  it('performs real end-to-end WebSocket discovery (kind: 10050) and NIP-17 gift-wrap delivery including ephemeral NIP-42 AUTH', async () => {
    const buyer = LocalKeySigner.generate();
    const merchant = LocalKeySigner.generate();
    const buyerPk = await buyer.getPublicKey();
    const merchantPk = await merchant.getPublicKey();
    const listingAddr = listingAddressTag(merchantPk, 'ws-integration-item');

    // Recipient DM relays: one open NIP-17 inbox relay + one NIP-42 write-gated relay
    const dmRelayOpen = await startMockNostrRelay({ requireAuthOnWrite: false });
    const dmRelayAuth = await startMockNostrRelay({ requireAuthOnWrite: true });
    const staleDmRelay = await startMockNostrRelay({ requireAuthOnWrite: false });
    activeMockRelays.push(dmRelayOpen, dmRelayAuth, staleDmRelay);

    const oldKind10050 = await merchant.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_100,
      tags: [['relay', staleDmRelay.url]],
      content: '',
    });
    const newKind10050 = await merchant.signEvent({
      kind: NOSTR_KINDS.DM_RELAY_LIST,
      created_at: 1_700_000_500,
      tags: [
        ['relay', dmRelayOpen.url],
        ['relay', dmRelayAuth.url],
      ],
      content: '',
    });

    // Two discovery relays: discovery1 holds stale list, discovery2 holds latest list
    const discovery1 = await startMockNostrRelay({ storedEvents: [oldKind10050] });
    const discovery2 = await startMockNostrRelay({ storedEvents: [newKind10050] });
    activeMockRelays.push(discovery1, discovery2);

    const client = new DmRelayClient({
      discoveryRelays: [discovery1.url, discovery2.url],
      discoveryTimeoutMs: 3_000,
      discoveryGraceAfterEventMs: 500,
      publishTimeoutMs: 3_000,
      postSuccessGraceMs: 1_000,
    });
    activeClients.push(client);

    const result = await client.notifyOrderStatusUpdate({
      signer: buyer,
      senderPubkey: buyerPk,
      counterpartyPubkey: merchantPk,
      payload: {
        type: 'order_created',
        orderId: 'ord-ws-e2e-1',
        listingAddress: listingAddr,
        listingSlug: 'ws-integration-item',
        listingTitle: 'WebSocket Verified Widget',
        listingType: 'digital',
        merchantPubkey: merchantPk,
        quantity: 1,
        unitPriceGrains: 50_000_000,
        shippingGrains: 0,
        totalGrains: 50_000_000,
        rail: 'xsl-ecash',
      },
      publicOrigin: 'https://marketplace.scruple.money',
      createdAt: 1_700_005_000,
    });

    expect(result).not.toBeNull();
    expect(result?.status).toBe('sent');
    expect(result?.relays).toEqual([dmRelayOpen.url, dmRelayAuth.url]);
    expect(new Set(result?.deliveredRelays)).toEqual(new Set([dmRelayOpen.url, dmRelayAuth.url]));
    expect(result?.failedRelays).toEqual([]);

    // Stale relay from older kind: 10050 must NOT receive the DM
    expect(staleDmRelay.receivedEvents).toHaveLength(0);

    // Both active DM relays must have received the exact NIP-17 kind: 1059 gift wrap
    expect(dmRelayOpen.receivedEvents).toHaveLength(1);
    expect(dmRelayAuth.receivedEvents).toHaveLength(1);

    const receivedWrap = dmRelayOpen.receivedEvents[0]!;
    expect(receivedWrap.kind).toBe(NOSTR_KINDS.GIFT_WRAP);
    expect(receivedWrap.pubkey).not.toBe(buyerPk);
    expect(receivedWrap.tags).toEqual([['p', merchantPk]]);

    // NIP-42 AUTH on dmRelayAuth must use an ephemeral key (NEVER leaking buyer's real pubkey!)
    expect(dmRelayAuth.receivedAuthPubkeys.length).toBeGreaterThanOrEqual(1);
    for (const authPk of dmRelayAuth.receivedAuthPubkeys) {
      expect(authPk).not.toBe(buyerPk);
      expect(authPk).not.toBe(merchantPk);
    }

    // Merchant unwraps the delivered gift wrap using their private key
    const unwrapped = await unwrapGiftWrap(merchant, receivedWrap, merchantPk);
    expect(unwrapped.kind).toBe('dm');
    if (unwrapped.kind === 'dm') {
      expect(unwrapped.message.senderPubkey).toBe(buyerPk);
      expect(unwrapped.message.recipientPubkey).toBe(merchantPk);
      expect(unwrapped.message.content).toContain('Scruple Marketplace — New Order Requested');
      expect(unwrapped.message.content).toContain('WebSocket Verified Widget');
      expect(unwrapped.message.content).toContain('0.5 XSL');
      expect(unwrapped.message.content).toContain(
        'https://marketplace.scruple.money/orders/ord-ws-e2e-1',
      );
    }
  });
});
