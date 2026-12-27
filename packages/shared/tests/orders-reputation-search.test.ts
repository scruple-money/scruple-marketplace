import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildOrderStepRumorTemplate,
  buildReviewTemplate,
  computeListingReputation,
  computeMerchantReputation,
  computeVerifiedOrderSet,
  deriveAllOrders,
  encodeScashToken,
  filterAndSortListings,
  isReviewVerified,
  listingAddressTag,
  parseListingEvent,
  parseOrderReceiptEvent,
  parseOrderStepJson,
  parseReviewEvent,
  reduceOrderTimeline,
  validateOrderStepPayload,
  type OrderStepEnvelope,
} from '../src/index.js';

describe('Private Order State Machine (kind: 1420 reducer)', () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const buyerSk = generateSecretKey();
  const buyerPk = getPublicKey(buyerSk);
  const attackerSk = generateSecretKey();
  const attackerPk = getPublicKey(attackerSk);

  const listingAddr = listingAddressTag(merchantPk, 'hardware-node-kit');
  const fedId = 'ab'.repeat(32);
  const ecashToken = encodeScashToken({
    fedId,
    gatewayUrl: 'https://scruple.grownostr.org',
    memo: 'order-ecash-1',
    notes: [
      {
        treeId: 0,
        leafIndex: 42,
        amount: 210_000_000n,
        secret: new Uint8Array(32).fill(0x77),
      },
    ],
  });
  const lockedEcashToken = encodeScashToken({
    fedId,
    gatewayUrl: 'https://scruple.grownostr.org',
    memo: 'locked-note',
    notes: [
      {
        treeId: 0,
        leafIndex: 7,
        amount: 210_000_000n,
        secret: new Uint8Array(32).fill(0x55),
        lockDesc: new Uint8Array([0x01, 0x02, 0x03]),
      },
    ],
  });

  it('validates order arithmetic, enforces eCash-only rails & bearer tokens, and rejects bad steps', () => {
    const badTotal = validateOrderStepPayload({
      type: 'order_created',
      orderId: 'ord-bad',
      listingAddress: listingAddr,
      listingSlug: 'hardware-node-kit',
      listingTitle: 'Hardware Node Kit',
      listingType: 'physical',
      merchantPubkey: merchantPk,
      quantity: 2,
      unitPriceGrains: 100_000_000,
      shippingGrains: 10_000_000,
      totalGrains: 999, // wrong!
      rail: 'xsl-ecash',
    });
    expect(badTotal.ok).toBe(false);

    // L1 rail is strictly rejected across order steps
    expect(
      validateOrderStepPayload({
        type: 'order_created',
        orderId: 'ord-l1-rejected',
        listingAddress: listingAddr,
        listingSlug: 'hardware-node-kit',
        listingTitle: 'Hardware Node Kit',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 1,
        unitPriceGrains: 100_000_000,
        shippingGrains: 0,
        totalGrains: 100_000_000,
        rail: 'xsl-l1',
      }).ok,
    ).toBe(false);

    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        rail: 'xsl-l1',
      }).ok,
    ).toBe(false);

    // order_accepted does not require an L1 paymentAddress and validates ecashMints
    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        rail: 'xsl-ecash',
        ecashMints: ['https://scruple.grownostr.org'],
      }).ok,
    ).toBe(true);
    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        ecashMints: ['http://insecure.example'],
      }).ok,
    ).toBe(false);

    expect(
      validateOrderStepPayload({
        type: 'payment_sent',
        orderId: 'ord-1',
        rail: 'xsl-l1',
        txid: 'f'.repeat(64),
      }).ok,
    ).toBe(false);

    expect(
      validateOrderStepPayload({
        type: 'payment_confirmed',
        orderId: 'ord-1',
        rail: 'xsl-l1',
      }).ok,
    ).toBe(false);

    const badEcash = validateOrderStepPayload({
      type: 'payment_sent',
      orderId: 'ord-1',
      rail: 'xsl-ecash',
      ecashToken: 'scashAinvalidtoken',
    });
    expect(badEcash.ok).toBe(false);

    // Locked (non-bearer) eCash tokens rejected via validateBearerScashToken
    const lockedRes = validateOrderStepPayload({
      type: 'payment_sent',
      orderId: 'ord-1',
      rail: 'xsl-ecash',
      ecashToken: lockedEcashToken,
    });
    expect(lockedRes.ok).toBe(false);

    const rumor = buildOrderStepRumorTemplate({
      recipientPubkey: merchantPk,
      payload: {
        type: 'order_note',
        orderId: 'ord-1',
        text: 'Can you include EU plug adapter?',
      },
      createdAt: 1700000100,
    });
    expect(rumor.kind).toBe(1420);
    expect(rumor.tags).toEqual([
      ['p', merchantPk],
      ['d', 'ord-1'],
    ]);
    expect(parseOrderStepJson(rumor.content)).toEqual({
      type: 'order_note',
      orderId: 'ord-1',
      text: 'Can you include EU plug adapter?',
    });
  });

  it('folds a full eCash physical order lifecycle with role enforcement and deduplication', () => {
    const baseCreated: OrderStepEnvelope = {
      id: 'step-1',
      senderPubkey: buyerPk,
      createdAt: 1000,
      payload: {
        type: 'order_created',
        orderId: 'ord-phys-1',
        listingAddress: listingAddr,
        listingSlug: 'hardware-node-kit',
        listingTitle: 'Hardware Node Kit',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 2,
        unitPriceGrains: 100_000_000,
        shippingGrains: 10_000_000,
        totalGrains: 210_000_000,
        rail: 'xsl-ecash',
        shippingZoneId: 'us-tracked',
        shippingZoneName: 'US Tracked',
        shippingAddress: {
          recipientName: 'Ada Lovelace',
          line1: '10 Analytical Engine Way',
          city: 'London',
          postalCode: 'SW1A 1AA',
          country: 'UK',
        },
      },
    };

    // Requested state: merchant can accept/decline/note; buyer can cancel/note
    const s1Merchant = reduceOrderTimeline([baseCreated], merchantPk)!;
    expect(s1Merchant.status).toBe('requested');
    expect(s1Merchant.viewerRole).toBe('merchant');
    expect(s1Merchant.allowedActions).toEqual(['accept', 'decline', 'note']);

    const s1Buyer = reduceOrderTimeline([baseCreated], buyerPk)!;
    expect(s1Buyer.allowedActions).toEqual(['cancel', 'note']);

    const steps: OrderStepEnvelope[] = [
      // Duplicate + out-of-order + attacker spoofing steps to verify robustness
      baseCreated,
      { ...baseCreated }, // duplicate id ignored
      {
        id: 'step-spoof-accept',
        senderPubkey: attackerPk, // attacker cannot accept!
        createdAt: 1005,
        payload: {
          type: 'order_accepted',
          orderId: 'ord-phys-1',
          ecashMintUrl: 'https://scruple.grownostr.org',
        },
      },
      {
        id: 'step-buyer-premature-complete',
        senderPubkey: buyerPk, // buyer cannot complete before fulfilled!
        createdAt: 1006,
        payload: { type: 'order_completed', orderId: 'ord-phys-1' },
      },
      {
        id: 'step-6-complete',
        senderPubkey: buyerPk,
        createdAt: 1060,
        payload: { type: 'order_completed', orderId: 'ord-phys-1', note: 'Arrived intact!' },
      },
      {
        id: 'step-2-accept',
        senderPubkey: merchantPk,
        createdAt: 1010,
        payload: {
          type: 'order_accepted',
          orderId: 'ord-phys-1',
          ecashMints: ['https://scruple.grownostr.org'],
          estimatedFulfillment: '2 business days',
        },
      },
      {
        id: 'step-3-pay',
        senderPubkey: buyerPk,
        createdAt: 1020,
        payload: {
          type: 'payment_sent',
          orderId: 'ord-phys-1',
          rail: 'xsl-ecash',
          amountGrains: 210_000_000,
          ecashToken,
        },
      },
      {
        id: 'step-4-confirm',
        senderPubkey: merchantPk,
        createdAt: 1030,
        payload: {
          type: 'payment_confirmed',
          orderId: 'ord-phys-1',
          rail: 'xsl-ecash',
          note: 'Redeemed at mint',
        },
      },
      {
        id: 'step-5-fulfill',
        senderPubkey: merchantPk,
        createdAt: 1040,
        payload: {
          type: 'order_fulfilled',
          orderId: 'ord-phys-1',
          carrier: 'DHL Express',
          trackingNumber: 'DHL998877',
          trackingUrl: 'https://dhl.example/track/DHL998877',
        },
      },
    ];

    const finalBuyer = reduceOrderTimeline(steps, buyerPk)!;
    expect(finalBuyer.status).toBe('completed');
    expect(finalBuyer.merchantEcashMintUrl).toBe('https://scruple.grownostr.org');
    expect(finalBuyer.paymentEcashToken).toBe(ecashToken);
    expect(finalBuyer.fulfillment?.carrier).toBe('DHL Express');
    expect(finalBuyer.fulfillment?.trackingNumber).toBe('DHL998877');
    expect(finalBuyer.completedAt).toBe(1060);
    // Spoofed accept and premature complete must NOT appear in timeline
    expect(finalBuyer.timeline.map((t) => t.id)).toEqual([
      'step-1',
      'step-2-accept',
      'step-3-pay',
      'step-4-confirm',
      'step-5-fulfill',
      'step-6-complete',
    ]);
    expect(finalBuyer.allowedActions).toEqual(['publish_receipt', 'leave_review', 'note']);

    const finalMerchant = reduceOrderTimeline(steps, merchantPk)!;
    expect(finalMerchant.allowedActions).toEqual(['publish_receipt', 'note']);
  });

  it('orders same-second lifecycle transitions causally regardless of lexicographic event id order', () => {
    const sameSec = 1700005555;
    const steps: OrderStepEnvelope[] = [
      // Deliberately assign lexicographically EARLIER ids to LATER lifecycle steps
      {
        id: '0000-completed',
        senderPubkey: buyerPk,
        createdAt: sameSec,
        payload: { type: 'order_completed', orderId: 'ord-same-sec' },
      },
      {
        id: '1111-fulfilled',
        senderPubkey: merchantPk,
        createdAt: sameSec,
        payload: {
          type: 'order_fulfilled',
          orderId: 'ord-same-sec',
          deliveryUrl: 'https://example.org/deliverable',
        },
      },
      {
        id: '2222-confirmed',
        senderPubkey: merchantPk,
        createdAt: sameSec,
        payload: { type: 'payment_confirmed', orderId: 'ord-same-sec', rail: 'xsl-ecash' },
      },
      {
        id: '3333-paid',
        senderPubkey: buyerPk,
        createdAt: sameSec,
        payload: {
          type: 'payment_sent',
          orderId: 'ord-same-sec',
          rail: 'xsl-ecash',
          ecashToken,
        },
      },
      {
        id: '4444-accepted',
        senderPubkey: merchantPk,
        createdAt: sameSec,
        payload: {
          type: 'order_accepted',
          orderId: 'ord-same-sec',
          ecashMintUrl: 'https://scruple.grownostr.org',
        },
      },
      {
        id: '9999-created',
        senderPubkey: buyerPk,
        createdAt: sameSec,
        payload: {
          type: 'order_created',
          orderId: 'ord-same-sec',
          listingAddress: listingAddr,
          listingSlug: 'hardware-node-kit',
          listingTitle: 'Fast Audit',
          listingType: 'service',
          merchantPubkey: merchantPk,
          quantity: 1,
          unitPriceGrains: 210_000_000,
          shippingGrains: 0,
          totalGrains: 210_000_000,
          rail: 'xsl-ecash',
        },
      },
    ];

    const derived = reduceOrderTimeline(steps, buyerPk)!;
    expect(derived.status).toBe('completed');
    expect(derived.timeline.map((t) => t.payload.type)).toEqual([
      'order_created',
      'order_accepted',
      'payment_sent',
      'payment_confirmed',
      'order_fulfilled',
      'order_completed',
    ]);
  });

  it('folds an eCash service order and decodes SIP-0002 payment summary automatically', () => {
    const steps: OrderStepEnvelope[] = [
      {
        id: 'e1',
        senderPubkey: buyerPk,
        createdAt: 2000,
        payload: {
          type: 'order_created',
          orderId: 'ord-ecash-1',
          listingAddress: listingAddr,
          listingSlug: 'hardware-node-kit',
          listingTitle: 'Code Audit',
          listingType: 'service',
          merchantPubkey: merchantPk,
          quantity: 1,
          unitPriceGrains: 210_000_000,
          shippingGrains: 0,
          totalGrains: 210_000_000,
          rail: 'xsl-ecash',
          projectBrief: 'Review commit abc1234',
        },
      },
      {
        id: 'e2',
        senderPubkey: merchantPk,
        createdAt: 2010,
        payload: {
          type: 'order_accepted',
          orderId: 'ord-ecash-1',
          ecashMintUrl: 'https://scruple.grownostr.org',
        },
      },
      {
        id: 'e3',
        senderPubkey: buyerPk,
        createdAt: 2020,
        payload: {
          type: 'payment_sent',
          orderId: 'ord-ecash-1',
          rail: 'xsl-ecash',
          ecashToken,
        },
      },
      {
        id: 'e4',
        senderPubkey: merchantPk,
        createdAt: 2030,
        payload: {
          type: 'order_fulfilled',
          orderId: 'ord-ecash-1',
          deliveryUrl: 'https://marketplace.scruple.money/media/' + 'd'.repeat(64) + '.pdf',
          deliveryNotes: 'Audit complete with 3 recommendations.',
        },
      },
    ];

    const derived = deriveAllOrders(steps, buyerPk);
    expect(derived).toHaveLength(1);
    const order = derived[0];
    expect(order.status).toBe('fulfilled');
    expect(order.paymentEcashToken).toBe(ecashToken);
    expect(order.paymentEcashSummary).toEqual({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      memo: 'order-ecash-1',
      noteCount: 1,
      totalAmountGrains: 210_000_000,
      hasLockedNotes: false,
      isBearer: true,
    });
    expect(order.fulfillment?.deliveryUrl).toContain('/media/');
    expect(order.allowedActions).toEqual(['complete', 'note']);
  });

  it('handles decline, cancel, and note transitions cleanly with strict role gating', () => {
    const baseCreated: OrderStepEnvelope = {
      id: 'dc-1',
      senderPubkey: buyerPk,
      createdAt: 3000,
      payload: {
        type: 'order_created',
        orderId: 'ord-dc-1',
        listingAddress: listingAddr,
        listingSlug: 'hardware-node-kit',
        listingTitle: 'Hardware Node Kit',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 1,
        unitPriceGrains: 50_000_000,
        shippingGrains: 0,
        totalGrains: 50_000_000,
        rail: 'xsl-ecash',
      },
    };

    // Merchant declines requested order
    const declined = reduceOrderTimeline(
      [
        baseCreated,
        {
          id: 'dc-2',
          senderPubkey: merchantPk,
          createdAt: 3010,
          payload: { type: 'order_declined', orderId: 'ord-dc-1', reason: 'Out of stock' },
        },
        // Further accept after decline must be ignored
        {
          id: 'dc-3',
          senderPubkey: merchantPk,
          createdAt: 3020,
          payload: { type: 'order_accepted', orderId: 'ord-dc-1', ecashMintUrl: 'https://scruple.grownostr.org' },
        },
      ],
      buyerPk,
    )!;
    expect(declined.status).toBe('declined');
    expect(declined.declineReason).toBe('Out of stock');
    expect(declined.allowedActions).toEqual(['note']);

    // Buyer cancels requested order + sends note
    const cancelled = reduceOrderTimeline(
      [
        baseCreated,
        {
          id: 'cc-2',
          senderPubkey: buyerPk,
          createdAt: 3015,
          payload: { type: 'order_cancelled', orderId: 'ord-dc-1', reason: 'Changed mind' },
        },
        {
          id: 'cc-3',
          senderPubkey: merchantPk,
          createdAt: 3020,
          payload: { type: 'order_note', orderId: 'ord-dc-1', text: 'No problem!' },
        },
      ],
      merchantPk,
    )!;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelReason).toBe('Changed mind');
    expect(cancelled.cancelledBy).toBe(buyerPk);
    expect(cancelled.timeline).toHaveLength(3);
    expect(cancelled.allowedActions).toEqual(['note']);
  });
});

describe('Mutual Receipt Reputation & Listing Search/Filter/Sort', () => {
  const merchant1Sk = generateSecretKey();
  const merchant1Pk = getPublicKey(merchant1Sk);
  const merchant2Sk = generateSecretKey();
  const merchant2Pk = getPublicKey(merchant2Sk);
  const buyer1Sk = generateSecretKey();
  const buyer1Pk = getPublicKey(buyer1Sk);
  const buyer2Sk = generateSecretKey();
  const buyer2Pk = getPublicKey(buyer2Sk);

  const list1Addr = listingAddressTag(merchant1Pk, 'pcb-miner');
  const list2Addr = listingAddressTag(merchant2Pk, 'rust-audit');

  it('computes verified orders only on mutual buyer+seller receipts and ignores self-reviews', () => {
    const rBuyer1 = parseOrderReceiptEvent(
      finalizeEvent(
        buildOrderReceiptTemplate({
          orderId: 'ord-verified-1',
          counterpartyPubkey: merchant1Pk,
          listingAddress: list1Addr,
          role: 'buyer',
          createdAt: 100,
        }),
        buyer1Sk,
      ),
    )!;
    const rSeller1 = parseOrderReceiptEvent(
      finalizeEvent(
        buildOrderReceiptTemplate({
          orderId: 'ord-verified-1',
          counterpartyPubkey: buyer1Pk,
          listingAddress: list1Addr,
          role: 'seller',
          createdAt: 110,
        }),
        merchant1Sk,
      ),
    )!;
    // Unilateral receipt (only buyer) -> must NOT count as verified
    const rUnilateral = parseOrderReceiptEvent(
      finalizeEvent(
        buildOrderReceiptTemplate({
          orderId: 'ord-unilateral',
          counterpartyPubkey: merchant1Pk,
          listingAddress: list1Addr,
          role: 'buyer',
          createdAt: 120,
        }),
        buyer2Sk,
      ),
    )!;

    const verified = computeVerifiedOrderSet([rBuyer1, rSeller1, rUnilateral]);
    expect(verified.size).toBe(1);
    expect(verified.has('ord-verified-1')).toBe(true);
    expect(verified.has('ord-unilateral')).toBe(false);

    const revVerified = parseReviewEvent(
      finalizeEvent(
        buildReviewTemplate({
          merchantPubkey: merchant1Pk,
          listingAddress: list1Addr,
          orderId: 'ord-verified-1',
          rating: 5,
          tags: ['fast-shipping', 'great-quality'],
          content: 'Verified purchase, stellar build.',
          createdAt: 200,
        }),
        buyer1Sk,
      ),
    )!;
    const revDispute = parseReviewEvent(
      finalizeEvent(
        buildReviewTemplate({
          merchantPubkey: merchant1Pk,
          listingAddress: list1Addr,
          orderId: 'ord-unilateral',
          rating: 2,
          kindType: 'dispute',
          tags: ['delayed'],
          content: 'Still waiting on customs.',
          createdAt: 210,
        }),
        buyer2Sk,
      ),
    )!;
    // Self-review attempt by merchant1 -> must be excluded!
    const revSelf = parseReviewEvent(
      finalizeEvent(
        buildReviewTemplate({
          reviewId: 'self-boost',
          merchantPubkey: merchant1Pk,
          listingAddress: list1Addr,
          rating: 5,
          content: 'I am awesome!',
          createdAt: 220,
        }),
        merchant1Sk,
      ),
    )!;

    expect(isReviewVerified(revVerified, verified)).toBe(true);
    expect(isReviewVerified(revDispute, verified)).toBe(false);

    const merchantRep = computeMerchantReputation(
      merchant1Pk,
      [revVerified, revDispute, revSelf],
      verified,
    );
    expect(merchantRep.totalReviews).toBe(2);
    expect(merchantRep.verifiedReviews).toBe(1);
    expect(merchantRep.verifiedOrderCount).toBe(1);
    expect(merchantRep.disputeCount).toBe(1);
    expect(merchantRep.averageRating).toBe(3.5);
    expect(merchantRep.positivePercent).toBe(50);
    expect(merchantRep.starCounts).toEqual({ 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 });
    expect(merchantRep.topTags.map((t) => t.tag)).toContain('fast-shipping');

    const listingRep = computeListingReputation(
      list1Addr,
      [revVerified, revDispute, revSelf],
      verified,
    );
    expect(listingRep.totalReviews).toBe(2);
    expect(listingRep.verifiedOrderCount).toBe(1);
  });

  it('filters and sorts listings across text, rail, stock, price, category group, and rating', () => {
    const l1 = parseListingEvent(
      finalizeEvent(
        buildListingTemplate({
          slug: 'pcb-miner',
          title: 'RandomX Open Frame',
          summary: 'Aluminum chassis',
          description: 'Great airflow for CPU mining.',
          listingType: 'physical',
          category: 'hardware-electronics',
          priceGrains: 200_000_000,
          acceptedRails: ['xsl-ecash'],
          stock: 3,
          tags: ['mining', 'hardware'],
          publishedAt: 1000,
        }),
        merchant1Sk,
      ),
    )!;
    const l2 = parseListingEvent(
      finalizeEvent(
        buildListingTemplate({
          slug: 'rust-audit',
          title: 'Rust Cryptography Audit',
          summary: 'BLAKE3 and STARK circuit review',
          description: 'Delivered in 5 days.',
          listingType: 'service',
          category: 'code-review-audit',
          priceGrains: 500_000_000,
          acceptedRails: ['xsl-ecash'],
          tags: ['rust', 'security'],
          publishedAt: 2000,
        }),
        merchant2Sk,
      ),
    )!;
    const l3Sold = parseListingEvent(
      finalizeEvent(
        buildListingTemplate({
          slug: 'sold-mug',
          title: 'Ceramic Scruple Mug',
          description: 'Hand-glazed mug',
          listingType: 'physical',
          category: 'home-goods',
          priceGrains: 50_000_000,
          acceptedRails: ['xsl-ecash'],
          status: 'sold',
          stock: 0,
          publishedAt: 3000,
        }),
        merchant1Sk,
      ),
    )!;

    const all = [l1, l2, l3Sold];
    const ctx = {
      merchantNames: { [merchant1Pk]: 'Forge Works', [merchant2Pk]: 'Cipher Lab' },
      merchantReputations: {
        [merchant1Pk]: {
          averageRating: 4.2,
          totalReviews: 5,
          verifiedReviews: 4,
          disputeCount: 0,
          verifiedOrderCount: 4,
          positivePercent: 80,
          starCounts: { 1: 0, 2: 0, 3: 1, 4: 2, 5: 2 },
          topTags: [],
        },
        [merchant2Pk]: {
          averageRating: 4.9,
          totalReviews: 12,
          verifiedReviews: 10,
          disputeCount: 0,
          verifiedOrderCount: 10,
          positivePercent: 100,
          starCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 11 },
          topTags: [],
        },
      },
    };

    // Default excludes paused/sold and sorts newest first
    expect(filterAndSortListings(all, {}, ctx).map((l) => l.slug)).toEqual([
      'rust-audit',
      'pcb-miner',
    ]);
    // Include sold + price_asc
    expect(
      filterAndSortListings(all, { includePausedOrSold: true, sort: 'price_asc' }, ctx).map(
        (l) => l.slug,
      ),
    ).toEqual(['sold-mug', 'pcb-miner', 'rust-audit']);
    // Search by merchant name + keyword
    expect(filterAndSortListings(all, { query: 'cipher stark' }, ctx).map((l) => l.slug)).toEqual([
      'rust-audit',
    ]);
    // Filter by rail & minRating
    expect(
      filterAndSortListings(all, { rail: 'xsl-ecash', minRating: 4.5 }, ctx).map((l) => l.slug),
    ).toEqual(['rust-audit']);
    // Filter by categoryGroup = physical
    expect(
      filterAndSortListings(all, { categoryGroup: 'physical' }, ctx).map((l) => l.slug),
    ).toEqual(['pcb-miner']);
    // Sort by top_rated & most_reviewed
    expect(filterAndSortListings(all, { sort: 'top_rated' }, ctx).map((l) => l.slug)).toEqual([
      'rust-audit',
      'pcb-miner',
    ]);
    expect(filterAndSortListings(all, { sort: 'most_reviewed' }, ctx).map((l) => l.slug)).toEqual([
      'rust-audit',
      'pcb-miner',
    ]);
    // Verify list2Addr matches l2
    expect(l2.addressTag).toBe(list2Addr);
  });
});
