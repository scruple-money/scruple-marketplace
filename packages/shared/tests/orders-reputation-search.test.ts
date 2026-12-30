import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildOrderStatusNotification,
  buildOrderStepRumorTemplate,
  buildReviewTemplate,
  computeListingReputation,
  computeMerchantReputation,
  computeVerifiedOrderSet,
  deriveAllOrders,
  encodeScashToken,
  filterAndSortListings,
  formatAddressBech32m,
  isOrderStatusUpdateStep,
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

  it('validates order arithmetic, supports eCash & per-order on-chain rails, and rejects bad steps', () => {
    const freshOrderAddr = formatAddressBech32m('mainnet', 1, '33'.repeat(32))!;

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

    // Both xsl-ecash and xsl-l1 are valid on order_created; unknown rails rejected
    expect(
      validateOrderStepPayload({
        type: 'order_created',
        orderId: 'ord-l1-ok',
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
    ).toBe(true);

    expect(
      validateOrderStepPayload({
        type: 'order_created',
        orderId: 'ord-bad-rail',
        listingAddress: listingAddr,
        listingSlug: 'hardware-node-kit',
        listingTitle: 'Hardware Node Kit',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 1,
        unitPriceGrains: 100_000_000,
        shippingGrains: 0,
        totalGrains: 100_000_000,
        rail: 'btc-ln',
      }).ok,
    ).toBe(false);

    // On-chain order_accepted MUST include a valid per-order paymentAddress
    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        rail: 'xsl-l1',
      }).ok,
    ).toBe(false);
    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        rail: 'xsl-l1',
        paymentAddress: 'not-a-scruple-address',
      }).ok,
    ).toBe(false);
    expect(
      validateOrderStepPayload({
        type: 'order_accepted',
        orderId: 'ord-1',
        rail: 'xsl-l1',
        paymentAddress: freshOrderAddr,
      }).ok,
    ).toBe(true);

    // eCash order_accepted does not require a paymentAddress and validates ecashMints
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

    // On-chain payment_sent requires a 64-char hex txid
    expect(
      validateOrderStepPayload({
        type: 'payment_sent',
        orderId: 'ord-1',
        rail: 'xsl-l1',
      }).ok,
    ).toBe(false);
    expect(
      validateOrderStepPayload({
        type: 'payment_sent',
        orderId: 'ord-1',
        rail: 'xsl-l1',
        txid: 'f'.repeat(64),
      }).ok,
    ).toBe(true);

    expect(
      validateOrderStepPayload({
        type: 'payment_confirmed',
        orderId: 'ord-1',
        rail: 'xsl-l1',
        txid: 'f'.repeat(64),
        confirmations: 2,
      }).ok,
    ).toBe(true);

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

  it('enforces seller per-order address delivery on on-chain (xsl-l1) orders before buyer can pay', () => {
    const freshAddr = formatAddressBech32m('mainnet', 1, '44'.repeat(32))!;
    const txid = 'e'.repeat(64);

    const created: OrderStepEnvelope = {
      id: 'l1-step-1',
      senderPubkey: buyerPk,
      createdAt: 4000,
      payload: {
        type: 'order_created',
        orderId: 'ord-l1-privacy-1',
        listingAddress: listingAddr,
        listingSlug: 'hardware-node-kit',
        listingTitle: 'Hardware Node Kit',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 1,
        unitPriceGrains: 250_000_000,
        shippingGrains: 10_000_000,
        totalGrains: 260_000_000,
        rail: 'xsl-l1',
      },
    };

    // 1. After order_created, buyer must wait for seller to provide a fresh address
    const waitingBuyer = reduceOrderTimeline([created], buyerPk)!;
    expect(waitingBuyer.status).toBe('requested');
    expect(waitingBuyer.rail).toBe('xsl-l1');
    expect(waitingBuyer.merchantPaymentAddress).toBeNull();
    expect(waitingBuyer.allowedActions).toEqual(['cancel', 'note']);

    // 2. Merchant accept WITHOUT paymentAddress (omitting rail) is ignored by state machine!
    const badAccept: OrderStepEnvelope = {
      id: 'l1-step-bad-accept',
      senderPubkey: merchantPk,
      createdAt: 4005,
      payload: {
        type: 'order_accepted',
        orderId: 'ord-l1-privacy-1',
        merchantNote: 'Forgot address!',
      },
    };
    const stillRequested = reduceOrderTimeline([created, badAccept], buyerPk)!;
    expect(stillRequested.status).toBe('requested');
    expect(stillRequested.merchantPaymentAddress).toBeNull();

    // 3. Premature payment_sent before seller provides address is ignored!
    const prematurePay: OrderStepEnvelope = {
      id: 'l1-step-premature-pay',
      senderPubkey: buyerPk,
      createdAt: 4008,
      payload: {
        type: 'payment_sent',
        orderId: 'ord-l1-privacy-1',
        rail: 'xsl-l1',
        txid,
      },
    };
    expect(reduceOrderTimeline([created, prematurePay], buyerPk)!.status).toBe('requested');

    // 4. Seller accepts with fresh per-order address -> unlocks buyer payment
    const goodAccept: OrderStepEnvelope = {
      id: 'l1-step-2-accept',
      senderPubkey: merchantPk,
      createdAt: 4010,
      payload: {
        type: 'order_accepted',
        orderId: 'ord-l1-privacy-1',
        rail: 'xsl-l1',
        paymentAddress: freshAddr,
        estimatedFulfillment: 'Ships within 2 days',
      },
    };
    const acceptedBuyer = reduceOrderTimeline([created, badAccept, goodAccept], buyerPk)!;
    expect(acceptedBuyer.status).toBe('accepted');
    expect(acceptedBuyer.merchantPaymentAddress).toBe(freshAddr);
    expect(acceptedBuyer.allowedActions).toEqual(['send_payment', 'cancel', 'note']);

    // 5. Buyer cannot pay with wrong rail (eCash token on an on-chain order)
    const wrongRailPay: OrderStepEnvelope = {
      id: 'l1-step-wrong-rail',
      senderPubkey: buyerPk,
      createdAt: 4015,
      payload: {
        type: 'payment_sent',
        orderId: 'ord-l1-privacy-1',
        rail: 'xsl-ecash',
        ecashToken,
      },
    };
    expect(reduceOrderTimeline([created, goodAccept, wrongRailPay], buyerPk)!.status).toBe(
      'accepted',
    );

    // 6. Full on-chain lifecycle completes cleanly
    const fullL1 = reduceOrderTimeline(
      [
        created,
        goodAccept,
        {
          id: 'l1-step-3-pay',
          senderPubkey: buyerPk,
          createdAt: 4020,
          payload: {
            type: 'payment_sent',
            orderId: 'ord-l1-privacy-1',
            rail: 'xsl-l1',
            amountGrains: 260_000_000,
            txid,
          },
        },
        {
          id: 'l1-step-4-confirm',
          senderPubkey: merchantPk,
          createdAt: 4030,
          payload: {
            type: 'payment_confirmed',
            orderId: 'ord-l1-privacy-1',
            rail: 'xsl-l1',
            txid,
            confirmations: 3,
          },
        },
        {
          id: 'l1-step-5-fulfill',
          senderPubkey: merchantPk,
          createdAt: 4040,
          payload: {
            type: 'order_fulfilled',
            orderId: 'ord-l1-privacy-1',
            carrier: 'USPS',
            trackingNumber: '9400111899',
          },
        },
        {
          id: 'l1-step-6-complete',
          senderPubkey: buyerPk,
          createdAt: 4050,
          payload: {
            type: 'order_completed',
            orderId: 'ord-l1-privacy-1',
          },
        },
      ],
      buyerPk,
    )!;
    expect(fullL1.status).toBe('completed');
    expect(fullL1.rail).toBe('xsl-l1');
    expect(fullL1.merchantPaymentAddress).toBe(freshAddr);
    expect(fullL1.paymentTxid).toBe(txid);
    expect(fullL1.paymentConfirmations).toBe(3);
    expect(fullL1.fulfillment?.trackingNumber).toBe('9400111899');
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
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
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
    expect(
      filterAndSortListings(all, { rail: 'xsl-l1' }, ctx).map((l) => l.slug),
    ).toEqual(['pcb-miner']);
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

describe('Order Status NIP-17 DM Notification Builder', () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const buyerSk = generateSecretKey();
  const buyerPk = getPublicKey(buyerSk);
  const listingAddr = listingAddressTag(merchantPk, 'brass-scruple-weights');
  const freshOrderAddr = formatAddressBech32m('mainnet', 1, '44'.repeat(32))!;
  const l1Txid = 'c'.repeat(64);
  const bearerToken = encodeScashToken({
    fedId: 'de'.repeat(32),
    gatewayUrl: 'https://scruple.grownostr.org',
    memo: 'ord-notify-1',
    notes: [
      {
        treeId: 0,
        leafIndex: 3,
        amount: 250_000_000n,
        secret: new Uint8Array(32).fill(0x2a),
      },
    ],
  });

  const baseOrder = reduceOrderTimeline(
    [
      {
        id: 'step-create-1',
        senderPubkey: buyerPk,
        createdAt: 1_700_000_000,
        payload: {
          type: 'order_created',
          orderId: 'ord-notify-1',
          listingAddress: listingAddr,
          listingSlug: 'brass-scruple-weights',
          listingTitle: 'Brass Scruple Weights',
          listingType: 'physical',
          merchantPubkey: merchantPk,
          quantity: 2,
          unitPriceGrains: 120_000_000,
          shippingGrains: 10_000_000,
          totalGrains: 250_000_000,
          rail: 'xsl-ecash',
          shippingAddress: {
            recipientName: 'Ada Lovelace',
            line1: '10 Analytical Engine Way',
            city: 'London',
            postalCode: 'SW1A 1AA',
            country: 'GB',
            phone: '+44-555-0199',
          },
        },
      },
    ],
    merchantPk,
  )!;

  it('routes every status transition to the appropriate party and preserves strict privacy invariants', () => {
    const ORIGIN = 'https://marketplace.scruple.money';

    // 1. order_created (buyer -> merchant), must NOT leak shipping address PII or phone
    const createdNotif = buildOrderStatusNotification({
      payload: {
        type: 'order_created',
        orderId: 'ord-notify-1',
        listingAddress: listingAddr,
        listingSlug: 'brass-scruple-weights',
        listingTitle: 'Brass Scruple Weights',
        listingType: 'physical',
        merchantPubkey: merchantPk,
        quantity: 2,
        unitPriceGrains: 120_000_000,
        shippingGrains: 10_000_000,
        totalGrains: 250_000_000,
        rail: 'xsl-ecash',
        shippingAddress: {
          recipientName: 'Ada Lovelace',
          line1: '10 Analytical Engine Way',
          city: 'London',
          postalCode: 'SW1A 1AA',
          country: 'GB',
          phone: '+44-555-0199',
        },
      },
      senderPubkey: buyerPk,
      publicOrigin: ORIGIN,
    });
    expect(createdNotif).not.toBeNull();
    expect(createdNotif?.recipientPubkey).toBe(merchantPk);
    expect(createdNotif?.recipientRole).toBe('merchant');
    expect(createdNotif?.status).toBe('requested');
    expect(createdNotif?.content).toContain('New Order Requested');
    expect(createdNotif?.content).toContain('Brass Scruple Weights (Qty 2)');
    expect(createdNotif?.content).toContain('2.5 XSL');
    expect(createdNotif?.content).toContain(`${ORIGIN}/orders/ord-notify-1`);
    expect(createdNotif?.content).not.toContain('Analytical Engine Way');
    expect(createdNotif?.content).not.toContain('+44-555-0199');

    // 2. order_accepted (merchant -> buyer), must NOT expose fresh per-order L1 address
    const acceptedNotif = buildOrderStatusNotification({
      payload: {
        type: 'order_accepted',
        orderId: 'ord-notify-1',
        rail: 'xsl-l1',
        paymentAddress: freshOrderAddr,
        estimatedFulfillment: 'Ships in 24h',
      },
      senderPubkey: merchantPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(acceptedNotif?.recipientPubkey).toBe(buyerPk);
    expect(acceptedNotif?.recipientRole).toBe('buyer');
    expect(acceptedNotif?.status).toBe('accepted');
    expect(acceptedNotif?.content).toContain('Order Accepted');
    expect(acceptedNotif?.content).toContain('On-Chain XSL');
    expect(acceptedNotif?.content).toContain('Ships in 24h');
    expect(acceptedNotif?.content).not.toContain(freshOrderAddr);

    // 3. order_declined (merchant -> buyer)
    const declinedNotif = buildOrderStatusNotification({
      payload: {
        type: 'order_declined',
        orderId: 'ord-notify-1',
        reason: 'Out of stock until Friday',
      },
      senderPubkey: merchantPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(declinedNotif?.recipientPubkey).toBe(buyerPk);
    expect(declinedNotif?.status).toBe('declined');
    expect(declinedNotif?.content).toContain('Out of stock until Friday');

    // 4a. payment_sent (eCash, buyer -> merchant): MUST NEVER leak bearer scashA... token!
    const paidEcashNotif = buildOrderStatusNotification({
      payload: {
        type: 'payment_sent',
        orderId: 'ord-notify-1',
        rail: 'xsl-ecash',
        amountGrains: 250_000_000,
        ecashToken: bearerToken,
      },
      senderPubkey: buyerPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(paidEcashNotif?.recipientPubkey).toBe(merchantPk);
    expect(paidEcashNotif?.status).toBe('payment_sent');
    expect(paidEcashNotif?.content).toContain('Payment Sent');
    expect(paidEcashNotif?.content).toContain('2.5 XSL');
    expect(paidEcashNotif?.content).not.toContain('scashA');
    expect(paidEcashNotif?.content).not.toContain(bearerToken);

    // 4b. payment_sent (L1, buyer -> merchant): MUST NOT leak raw txid
    const paidL1Notif = buildOrderStatusNotification({
      payload: {
        type: 'payment_sent',
        orderId: 'ord-notify-1',
        rail: 'xsl-l1',
        amountGrains: 250_000_000,
        txid: l1Txid,
      },
      senderPubkey: buyerPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(paidL1Notif?.recipientPubkey).toBe(merchantPk);
    expect(paidL1Notif?.content).toContain('On-Chain XSL');
    expect(paidL1Notif?.content).not.toContain(l1Txid);

    // 5. payment_confirmed (merchant -> buyer)
    const confirmedNotif = buildOrderStatusNotification({
      payload: {
        type: 'payment_confirmed',
        orderId: 'ord-notify-1',
        rail: 'xsl-ecash',
        note: 'Claimed, packing now',
      },
      senderPubkey: merchantPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(confirmedNotif?.recipientPubkey).toBe(buyerPk);
    expect(confirmedNotif?.status).toBe('payment_confirmed');
    expect(confirmedNotif?.content).toContain('Payment Confirmed');
    expect(confirmedNotif?.content).toContain('Claimed, packing now');

    // 6. order_fulfilled (merchant -> buyer): includes carrier/tracking, hides private deliveryUrl/notes
    const fulfilledNotif = buildOrderStatusNotification({
      payload: {
        type: 'order_fulfilled',
        orderId: 'ord-notify-1',
        carrier: 'DHL Express',
        trackingNumber: '1Z999AA10123456784',
        deliveryUrl: 'https://secret.example/download-token-xyz',
        deliveryNotes: 'Private passcode 9999',
      },
      senderPubkey: merchantPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(fulfilledNotif?.recipientPubkey).toBe(buyerPk);
    expect(fulfilledNotif?.status).toBe('fulfilled');
    expect(fulfilledNotif?.content).toContain('DHL Express');
    expect(fulfilledNotif?.content).toContain('1Z999AA10123456784');
    expect(fulfilledNotif?.content).not.toContain('download-token-xyz');
    expect(fulfilledNotif?.content).not.toContain('passcode 9999');

    // 7. order_completed (buyer -> merchant)
    const completedNotif = buildOrderStatusNotification({
      payload: {
        type: 'order_completed',
        orderId: 'ord-notify-1',
        note: 'Arrived intact!',
      },
      senderPubkey: buyerPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(completedNotif?.recipientPubkey).toBe(merchantPk);
    expect(completedNotif?.status).toBe('completed');
    expect(completedNotif?.content).toContain('Order Completed');
    expect(completedNotif?.content).toContain('Arrived intact!');

    // 8a. order_cancelled by buyer -> notifies merchant
    const cancelledByBuyer = buildOrderStatusNotification({
      payload: {
        type: 'order_cancelled',
        orderId: 'ord-notify-1',
        reason: 'Changed mind',
      },
      senderPubkey: buyerPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(cancelledByBuyer?.recipientPubkey).toBe(merchantPk);
    expect(cancelledByBuyer?.recipientRole).toBe('merchant');
    expect(cancelledByBuyer?.content).toContain('Cancelled by: Buyer');

    // 8b. order_cancelled by merchant -> notifies buyer
    const cancelledByMerchant = buildOrderStatusNotification({
      payload: {
        type: 'order_cancelled',
        orderId: 'ord-notify-1',
        reason: 'Unable to fulfill',
      },
      senderPubkey: merchantPk,
      order: baseOrder,
      publicOrigin: ORIGIN,
    });
    expect(cancelledByMerchant?.recipientPubkey).toBe(buyerPk);
    expect(cancelledByMerchant?.recipientRole).toBe('buyer');
    expect(cancelledByMerchant?.content).toContain('Cancelled by: Seller');

    // 9. order_note is NOT a status change -> returns null
    expect(isOrderStatusUpdateStep({ type: 'order_note' })).toBe(false);
    expect(
      buildOrderStatusNotification({
        payload: { type: 'order_note', orderId: 'ord-notify-1', text: 'Quick question' },
        senderPubkey: buyerPk,
        order: baseOrder,
      }),
    ).toBeNull();

    // 10. Self-addressed updates return null
    expect(
      buildOrderStatusNotification({
        payload: {
          type: 'order_declined',
          orderId: 'ord-notify-1',
        },
        senderPubkey: buyerPk,
        fallbackCounterpartyPubkey: buyerPk,
      }),
    ).toBeNull();
  });
});
