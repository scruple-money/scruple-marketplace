import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getEventHash } from 'nostr-tools';
import * as nip44 from 'nostr-tools/nip44';
import {
  listingAddressTag,
  NOSTR_KINDS,
  reduceOrderTimeline,
  type NostrEvent,
  type OrderStepPayload,
} from '@scruple-marketplace/shared';
import {
  createDmWraps,
  createOrderStepWraps,
  unwrapGiftWrap,
  UnsupportedRumorKindError,
} from '../src/lib/nip59';
import { LocalKeySigner } from '../src/lib/signer';

describe('NIP-59 / NIP-17 wrap & unwrap engine (DMs + private order steps)', () => {
  it('wraps and unwraps NIP-17 DMs (kind: 14) for both recipient and sender self-copy', async () => {
    const buyer = LocalKeySigner.generate();
    const merchant = LocalKeySigner.generate();
    const buyerPk = await buyer.getPublicKey();
    const merchantPk = await merchant.getPublicKey();

    const bundle = await createDmWraps(
      buyer,
      buyerPk,
      merchantPk,
      'Hi, do you ship the hardware kit to Germany?',
      1_700_000_100,
    );

    expect(bundle.wraps).toHaveLength(2);
    expect(bundle.recipientWrap.kind).toBe(NOSTR_KINDS.GIFT_WRAP);
    expect(bundle.selfWrap?.kind).toBe(NOSTR_KINDS.GIFT_WRAP);
    // Ephemeral wrap pubkey must NOT reveal sender identity
    expect(bundle.recipientWrap.pubkey).not.toBe(buyerPk);

    // Merchant unwraps recipient wrap
    const merchantResult = await unwrapGiftWrap(merchant, bundle.recipientWrap, merchantPk);
    expect(merchantResult.kind).toBe('dm');
    if (merchantResult.kind === 'dm') {
      expect(merchantResult.message.id).toBe(bundle.message.id);
      expect(merchantResult.message.senderPubkey).toBe(buyerPk);
      expect(merchantResult.message.recipientPubkey).toBe(merchantPk);
      expect(merchantResult.message.peerPubkey).toBe(buyerPk);
      expect(merchantResult.message.outgoing).toBe(false);
      expect(merchantResult.message.content).toBe('Hi, do you ship the hardware kit to Germany?');
    }

    // Buyer unwraps self-copy wrap
    const buyerSelf = await unwrapGiftWrap(buyer, bundle.selfWrap!, buyerPk);
    expect(buyerSelf.kind).toBe('dm');
    if (buyerSelf.kind === 'dm') {
      expect(buyerSelf.message.id).toBe(bundle.message.id);
      expect(buyerSelf.message.senderPubkey).toBe(buyerPk);
      expect(buyerSelf.message.peerPubkey).toBe(merchantPk);
      expect(buyerSelf.message.outgoing).toBe(true);
    }

    // Recipient-only wrap (includeSelfCopy: false, protect: false) for external NIP-17 DM notifications
    const recipientOnly = await createDmWraps(
      buyer,
      buyerPk,
      merchantPk,
      'Order status update',
      1_700_000_200,
      { protect: false, includeSelfCopy: false },
    );
    expect(recipientOnly.selfWrap).toBeNull();
    expect(recipientOnly.wraps).toHaveLength(1);
    expect(recipientOnly.recipientWrap.tags).toEqual([['p', merchantPk]]);
    const unwrappedNotif = await unwrapGiftWrap(merchant, recipientOnly.recipientWrap, merchantPk);
    expect(unwrappedNotif.kind).toBe('dm');
    if (unwrappedNotif.kind === 'dm') {
      expect(unwrappedNotif.message.content).toBe('Order status update');
      expect(unwrappedNotif.message.senderPubkey).toBe(buyerPk);
    }
  });

  it('wraps and unwraps structured order steps (kind: 1420) and reduces cleanly into DerivedOrder', async () => {
    const buyer = LocalKeySigner.generate();
    const merchant = LocalKeySigner.generate();
    const buyerPk = await buyer.getPublicKey();
    const merchantPk = await merchant.getPublicKey();
    const listingCoord = listingAddressTag(merchantPk, 'cold-signer-kit');

    const createdPayload: OrderStepPayload = {
      type: 'order_created',
      orderId: 'ord-test-001',
      listingAddress: listingCoord,
      listingSlug: 'cold-signer-kit',
      listingTitle: 'Air-Gapped Cold Signer Kit',
      listingType: 'physical',
      merchantPubkey: merchantPk,
      quantity: 2,
      unitPriceGrains: 50_000_000,
      shippingGrains: 5_000_000,
      totalGrains: 105_000_000,
      rail: 'xsl-ecash',
      shippingZoneId: 'eu',
      shippingZoneName: 'Europe Tracked',
      shippingAddress: {
        recipientName: 'Ada Lovelace',
        line1: '10 Analytical Engine Way',
        city: 'London',
        postalCode: 'SW1A 1AA',
        country: 'GB',
      },
    };

    const createdBundle = await createOrderStepWraps(
      buyer,
      buyerPk,
      merchantPk,
      createdPayload,
      1_700_001_000,
    );

    const acceptedPayload: OrderStepPayload = {
      type: 'order_accepted',
      orderId: 'ord-test-001',
      rail: 'xsl-ecash',
      ecashMintUrl: 'https://scruple.grownostr.org',
      estimatedFulfillment: 'Ships within 48 hours',
    };

    const acceptedBundle = await createOrderStepWraps(
      merchant,
      merchantPk,
      buyerPk,
      acceptedPayload,
      1_700_001_200,
    );

    // Merchant unwraps buyer's order_created + merchant's own self-copy of order_accepted
    const mStep1 = await unwrapGiftWrap(merchant, createdBundle.counterpartyWrap, merchantPk);
    const mStep2 = await unwrapGiftWrap(merchant, acceptedBundle.selfWrap!, merchantPk);
    expect(mStep1.kind).toBe('order_step');
    expect(mStep2.kind).toBe('order_step');

    if (mStep1.kind === 'order_step' && mStep2.kind === 'order_step') {
      const derived = reduceOrderTimeline([mStep1.step, mStep2.step], merchantPk);
      expect(derived).not.toBeNull();
      expect(derived?.status).toBe('accepted');
      expect(derived?.buyerPubkey).toBe(buyerPk);
      expect(derived?.merchantPubkey).toBe(merchantPk);
      expect(derived?.totalGrains).toBe(105_000_000);
      expect(derived?.shippingAddress?.recipientName).toBe('Ada Lovelace');
      expect(derived?.merchantEcashMintUrl).toBe('https://scruple.grownostr.org');
    }
  });

  it('rejects tampered wrap signatures, forged impersonated rumors, and tampered rumor hashes', async () => {
    const attacker = LocalKeySigner.generate();
    const victim = LocalKeySigner.generate();
    const impersonated = LocalKeySigner.generate();
    const attackerPk = await attacker.getPublicKey();
    const victimPk = await victim.getPublicKey();
    const impersonatedPk = await impersonated.getPublicKey();

    // 1. Tampered outer wrap signature
    const validDm = await createDmWraps(attacker, attackerPk, victimPk, 'hello');
    const tamperedWrap: NostrEvent = {
      ...validDm.recipientWrap,
      sig: '00'.repeat(64),
    };
    await expect(unwrapGiftWrap(victim, tamperedWrap, victimPk)).rejects.toThrow(
      /signature|hash/i,
    );

    // 2. Anti-impersonation check: rumor.pubkey !== seal.pubkey
    const forgedRumor = {
      kind: NOSTR_KINDS.PRIVATE_DM,
      pubkey: impersonatedPk, // Attacker tries to spoof another pubkey inside their own seal!
      created_at: 1_700_002_000,
      tags: [['p', victimPk]],
      content: 'Forged sender message',
    };
    const forgedRumorWithId = { ...forgedRumor, id: getEventHash(forgedRumor) };
    const encryptedForged = await attacker.nip44Encrypt(
      victimPk,
      JSON.stringify(forgedRumorWithId),
    );
    const attackerSeal = await attacker.signEvent({
      kind: NOSTR_KINDS.SEAL,
      created_at: 1_700_002_000,
      tags: [],
      content: encryptedForged,
    });
    const ephSk = generateSecretKey();
    const wrapKey = nip44.v2.utils.getConversationKey(ephSk, victimPk);
    const impersonatedWrap = finalizeEvent(
      {
        kind: NOSTR_KINDS.GIFT_WRAP,
        created_at: 1_700_002_000,
        tags: [['p', victimPk]],
        content: nip44.v2.encrypt(JSON.stringify(attackerSeal), wrapKey),
      },
      ephSk,
    ) as NostrEvent;

    await expect(unwrapGiftWrap(victim, impersonatedWrap, victimPk)).rejects.toThrow(
      /does not match seal author pubkey/i,
    );

    // 3. Tampered canonical rumor.id check
    const badHashRumor = {
      id: 'ff'.repeat(32),
      kind: NOSTR_KINDS.PRIVATE_DM,
      pubkey: attackerPk,
      created_at: 1_700_002_100,
      tags: [['p', victimPk]],
      content: 'Hash mismatch test',
    };
    const encBadHash = await attacker.nip44Encrypt(victimPk, JSON.stringify(badHashRumor));
    const badHashSeal = await attacker.signEvent({
      kind: NOSTR_KINDS.SEAL,
      created_at: 1_700_002_100,
      tags: [],
      content: encBadHash,
    });
    const ephSk2 = generateSecretKey();
    const badHashWrap = finalizeEvent(
      {
        kind: NOSTR_KINDS.GIFT_WRAP,
        created_at: 1_700_002_100,
        tags: [['p', victimPk]],
        content: nip44.v2.encrypt(
          JSON.stringify(badHashSeal),
          nip44.v2.utils.getConversationKey(ephSk2, victimPk),
        ),
      },
      ephSk2,
    ) as NostrEvent;

    await expect(unwrapGiftWrap(victim, badHashWrap, victimPk)).rejects.toThrow(
      /canonical event hash/i,
    );

    // 4. Unsupported rumor kind throws UnsupportedRumorKindError
    const otherBase = {
      kind: 9999,
      pubkey: attackerPk,
      created_at: 1_700_002_200,
      tags: [['p', victimPk]],
      content: 'unknown rumor kind',
    };
    const otherRumor = { ...otherBase, id: getEventHash(otherBase) };
    const otherSeal = await attacker.signEvent({
      kind: NOSTR_KINDS.SEAL,
      created_at: 1_700_002_200,
      tags: [],
      content: await attacker.nip44Encrypt(victimPk, JSON.stringify(otherRumor)),
    });
    const ephSk3 = generateSecretKey();
    const otherWrap = finalizeEvent(
      {
        kind: NOSTR_KINDS.GIFT_WRAP,
        created_at: 1_700_002_200,
        tags: [['p', victimPk]],
        content: nip44.v2.encrypt(
          JSON.stringify(otherSeal),
          nip44.v2.utils.getConversationKey(ephSk3, victimPk),
        ),
      },
      ephSk3,
    ) as NostrEvent;

    await expect(unwrapGiftWrap(victim, otherWrap, victimPk)).rejects.toBeInstanceOf(
      UnsupportedRumorKindError,
    );
  });
});
