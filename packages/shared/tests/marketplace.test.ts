import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import {
  DEFAULT_DM_DISCOVERY_RELAYS,
  DEFAULT_PROFILE_RELAYS,
  LISTING_STATUSES,
  LISTING_TYPES,
  MARKETPLACE_CATEGORIES,
  MAX_DM_RELAYS_PER_USER,
  NOSTR_KINDS,
  PHYSICAL_CONDITIONS,
  PUBLIC_MARKETPLACE_KINDS,
  REVIEW_TAGS,
  SCRUPLE_RAILS,
  buildAuthTemplate,
  buildDeletionTemplate,
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildReviewReplyTemplate,
  buildReviewTemplate,
  buildStallTemplate,
  ensureProtectedTag,
  formatAddressBech32m,
  getCategoriesByGroup,
  getCategoryBySlug,
  hasProtectedTag,
  listingAddressTag,
  normalizePubkey,
  normalizeRelayUrl,
  parseDmRelayListEvent,
  parseListingAddressTag,
  parseListingEvent,
  parseOrderReceiptEvent,
  parseReviewEvent,
  parseReviewReplyEvent,
  parseStallEvent,
  pubkeyToNpub,
  selectLatestDmRelayList,
  truncateNpub,
  validateListingInput,
  validateReviewInput,
  validateStallInput,
} from '../src/index.js';

describe('Nostr Utilities & Marketplace Constants', () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const npub = nip19.npubEncode(pk);

  it('normalizes pubkeys, relay URLs, NIP-42 auth, NIP-70 tags, and NIP-09 deletions', () => {
    expect(NOSTR_KINDS.MERCHANT_STALL).toBe(30017);
    expect(NOSTR_KINDS.LISTING).toBe(30402);
    expect(NOSTR_KINDS.ORDER_RECEIPT).toBe(30403);
    expect(NOSTR_KINDS.REVIEW).toBe(30404);
    expect(NOSTR_KINDS.REVIEW_REPLY).toBe(30405);
    expect(NOSTR_KINDS.ORDER_STEP).toBe(1420);
    expect(NOSTR_KINDS.GIFT_WRAP).toBe(1059);
    expect(NOSTR_KINDS.DM_RELAY_LIST).toBe(10050);
    expect(NOSTR_KINDS.BLOSSOM_AUTH).toBe(24242);
    expect(PUBLIC_MARKETPLACE_KINDS).not.toContain(NOSTR_KINDS.GIFT_WRAP);
    expect(DEFAULT_PROFILE_RELAYS).toContain('wss://purplepag.es');
    expect(DEFAULT_DM_DISCOVERY_RELAYS).toEqual([
      'wss://relay.damus.io',
      'wss://relay.primal.net',
      'wss://nos.lol',
      'wss://indexer.coracle.social',
      'wss://relay.ditto.pub',
    ]);

    expect(normalizePubkey(pk)).toBe(pk);
    expect(normalizePubkey(npub)).toBe(pk);
    expect(normalizePubkey(`nostr:${npub}`)).toBe(pk);
    expect(pubkeyToNpub(pk)).toBe(npub);
    expect(truncateNpub(pk)).toContain('…');

    expect(normalizeRelayUrl('WSS://Marketplace.Scruple.Money:443/ws/')).toBe(
      'wss://marketplace.scruple.money/ws',
    );
    expect(normalizeRelayUrl('https://marketplace.scruple.money')).toBeNull();

    const auth = buildAuthTemplate('wss://marketplace.scruple.money:443/ws/', 'chal-123', 1700000000);
    expect(auth.kind).toBe(22242);
    expect(auth.tags).toEqual([
      ['relay', 'wss://marketplace.scruple.money/ws'],
      ['challenge', 'chal-123'],
    ]);

    expect(hasProtectedTag({ tags: [['t', 'foo']] })).toBe(false);
    expect(hasProtectedTag({ tags: ensureProtectedTag([['t', 'foo']]) })).toBe(true);

    const del = buildDeletionTemplate({
      targetIds: ['a'.repeat(64)],
      targetAddresses: [`30402:${pk}:my-item`],
      targetKind: NOSTR_KINDS.LISTING,
      reason: 'Sold out',
    });
    expect(del.kind).toBe(5);
    expect(hasProtectedTag({ tags: del.tags })).toBe(false);
    expect(del.tags).toContainEqual(['e', 'a'.repeat(64)]);
    expect(del.tags).toContainEqual(['a', `30402:${pk}:my-item`]);
    expect(del.tags).toContainEqual(['k', '30402']);
  });

  it('defines diverse 30-category physical and digital/service taxonomy with eCash and on-chain settlement', () => {
    expect(SCRUPLE_RAILS).toEqual(['xsl-ecash', 'xsl-l1']);
    expect(LISTING_TYPES).toEqual(['physical', 'digital', 'service']);
    expect(LISTING_STATUSES).toEqual(['active', 'paused', 'sold']);
    expect(PHYSICAL_CONDITIONS).toEqual(['new', 'like-new', 'used', 'handmade']);
    expect(MARKETPLACE_CATEGORIES).toHaveLength(30);
    expect(getCategoriesByGroup('physical')).toHaveLength(15);
    expect(getCategoriesByGroup('digital-service')).toHaveLength(15);
    // All 12 original slugs remain backward-compatible + new diverse categories exist
    expect(getCategoryBySlug('hardware-electronics')?.name).toBe('Electronics & Hardware');
    expect(getCategoryBySlug('food-coffee-tea')?.group).toBe('physical');
    expect(getCategoryBySlug('crafts-handmade')?.group).toBe('physical');
    expect(getCategoryBySlug('code-review-audit')?.group).toBe('digital-service');
    expect(getCategoryBySlug('ai-automation')?.group).toBe('digital-service');
    expect(getCategoryBySlug('software-templates')?.group).toBe('digital-service');
    expect(REVIEW_TAGS.length).toBeGreaterThanOrEqual(10);
  });

  it('parses and verifies NIP-17 kind: 10050 DM relay lists with NIP-01 replaceable selection', () => {
    const otherSk = generateSecretKey();

    const older = finalizeEvent(
      {
        kind: NOSTR_KINDS.DM_RELAY_LIST,
        created_at: 1_700_000_100,
        tags: [
          ['relay', 'wss://old.inbox.example/'],
          ['relay', 'https://not-a-ws-relay.example'],
        ],
        content: '',
      },
      sk,
    );

    const newer = finalizeEvent(
      {
        kind: NOSTR_KINDS.DM_RELAY_LIST,
        created_at: 1_700_000_200,
        tags: [
          ['relay', 'WSS://Inbox.Nostr.Wine:443/'],
          ['relay', 'wss://auth.nostr1.com'],
          ['relay', 'wss://inbox.nostr.wine'], // duplicate after normalization
          ['r', 'wss://ignored-nip65-tag.example'],
        ],
        content: '',
      },
      sk,
    );

    const forged = {
      ...newer,
      created_at: 1_700_000_999,
      tags: [['relay', 'wss://evil.relay.example']],
    };

    const differentAuthor = finalizeEvent(
      {
        kind: NOSTR_KINDS.DM_RELAY_LIST,
        created_at: 1_700_000_999,
        tags: [['relay', 'wss://someone-else.example']],
        content: '',
      },
      otherSk,
    );

    const parsedNewer = parseDmRelayListEvent(newer);
    expect(parsedNewer?.relays).toEqual(['wss://inbox.nostr.wine', 'wss://auth.nostr1.com']);

    const selected = selectLatestDmRelayList([older, forged, differentAuthor, newer], pk);
    expect(selected).not.toBeNull();
    expect(selected?.eventId).toBe(newer.id);
    expect(selected?.relays).toEqual(['wss://inbox.nostr.wine', 'wss://auth.nostr1.com']);

    // Respects a newer intentionally empty kind: 10050 rather than falling back to an older list
    const cleared = finalizeEvent(
      {
        kind: NOSTR_KINDS.DM_RELAY_LIST,
        created_at: 1_700_000_300,
        tags: [],
        content: '',
      },
      sk,
    );
    const selectedCleared = selectLatestDmRelayList([older, newer, cleared], pk);
    expect(selectedCleared?.eventId).toBe(cleared.id);
    expect(selectedCleared?.relays).toEqual([]);

    // Enforces MAX_DM_RELAYS_PER_USER cap
    const manyTags = Array.from({ length: MAX_DM_RELAYS_PER_USER + 10 }, (_, idx) => [
      'relay',
      `wss://relay-${idx}.example.com`,
    ]);
    const capped = finalizeEvent(
      {
        kind: NOSTR_KINDS.DM_RELAY_LIST,
        created_at: 1_700_000_400,
        tags: manyTags,
        content: '',
      },
      sk,
    );
    expect(parseDmRelayListEvent(capped)?.relays).toHaveLength(MAX_DM_RELAYS_PER_USER);
  });
});

describe('Merchant Stall, Listing, Receipt, Review & Reply Builders / Parsers', () => {
  const merchantSk = generateSecretKey();
  const merchantPk = getPublicKey(merchantSk);
  const buyerSk = generateSecretKey();
  const buyerPk = getPublicKey(buyerSk);
  const merchantAddr = formatAddressBech32m('mainnet', 1, '11'.repeat(32))!;

  it('builds and parses a MerchantStall (kind: 30017) plus NIP-15 JSON fallback', () => {
    const tmpl = buildStallTemplate({
      stallId: 'workshop',
      name: 'Apothecary Hardware Works',
      tagline: 'Precision Scruple node kits & custom PCBs',
      description: 'Hand-assembled in Portland. Ships globally.',
      avatarUrl: '/media/' + 'a'.repeat(64) + '.png',
      bannerUrl: 'https://marketplace.scruple.money/media/' + 'b'.repeat(64) + '.jpg',
      location: 'Portland, OR',
      shippingOrigin: 'US',
      shippingPolicy: 'Ships within 48h via tracked parcel.',
      returnPolicy: '14-day replacement for DOA units.',
      responseTime: 'Within 12 hours',
      acceptedRails: ['xsl-ecash', 'xsl-l1'],
      ecashMints: ['https://scruple.grownostr.org/'],
      website: 'https://scruple.money',
    });

    const signed = finalizeEvent(tmpl, merchantSk);
    const parsed = parseStallEvent(signed);
    expect(parsed).not.toBeNull();
    expect(parsed!.stallId).toBe('workshop');
    expect(parsed!.name).toBe('Apothecary Hardware Works');
    expect(parsed!.acceptedRails).toEqual(['xsl-ecash', 'xsl-l1']);
    expect(parsed!.xslAddress).toBeNull();
    expect(parsed!.ecashMints).toEqual(['https://scruple.grownostr.org']);

    // NIP-15 JSON interop fallback (defaults to both rails)
    const nip15 = finalizeEvent(
      {
        kind: NOSTR_KINDS.MERCHANT_STALL,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['d', 'legacy-shop']],
        content: JSON.stringify({ name: 'Legacy NIP-15 Shop', description: 'Hello Nostr' }),
      },
      merchantSk,
    );
    const parsedNip15 = parseStallEvent(nip15);
    expect(parsedNip15?.name).toBe('Legacy NIP-15 Shop');
    expect(parsedNip15?.description).toBe('Hello Nostr');
    expect(parsedNip15?.acceptedRails).toEqual(['xsl-ecash', 'xsl-l1']);

    // On-chain-only and dual-rail stalls both parse cleanly; legacy xsl_address is stripped for privacy
    const l1OnlyStall = finalizeEvent(
      {
        kind: NOSTR_KINDS.MERCHANT_STALL,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['d', 'l1-shop'],
          ['name', 'On-Chain Only Shop'],
          ['rail', 'xsl-l1'],
          ['xsl_address', merchantAddr],
        ],
        content: 'On-chain only',
      },
      merchantSk,
    );
    const parsedL1Stall = parseStallEvent(l1OnlyStall);
    expect(parsedL1Stall?.acceptedRails).toEqual(['xsl-l1']);
    expect(parsedL1Stall?.xslAddress).toBeNull();

    const dualRailStall = finalizeEvent(
      {
        kind: NOSTR_KINDS.MERCHANT_STALL,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['d', 'dual-shop'],
          ['name', 'Dual Rail Shop'],
          ['rail', 'xsl-l1'],
          ['rail', 'xsl-ecash'],
        ],
        content: 'Dual rail',
      },
      merchantSk,
    );
    expect(parseStallEvent(dualRailStall)?.acceptedRails).toEqual(['xsl-l1', 'xsl-ecash']);

    // Unsupported rail only is rejected by parser
    const badRailStall = finalizeEvent(
      {
        kind: NOSTR_KINDS.MERCHANT_STALL,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['d', 'bad-shop'],
          ['name', 'Unsupported Rail Shop'],
          ['rail', 'btc-ln'],
        ],
        content: 'Unsupported',
      },
      merchantSk,
    );
    expect(parseStallEvent(badRailStall)).toBeNull();

    expect(validateStallInput({ name: 'X' }).ok).toBe(false);
    // Static public xslAddress is strictly rejected to prevent address reuse
    expect(validateStallInput({ name: 'Good Shop', xslAddress: merchantAddr }).ok).toBe(false);
    expect(validateStallInput({ name: 'Good Shop', xslAddress: 'not-an-address' }).ok).toBe(false);
    expect(validateStallInput({ name: 'Good Shop', acceptedRails: ['xsl-l1'] }).ok).toBe(true);
    expect(
      validateStallInput({
        name: 'Good Shop',
        acceptedRails: ['btc-ln' as unknown as 'xsl-ecash'],
      }).ok,
    ).toBe(false);
  });

  it('builds and parses physical & digital/service MarketplaceListings (kind: 30402)', () => {
    const physicalTmpl = buildListingTemplate({
      slug: 'scruple-node-enclosure',
      title: 'Milled Aluminum Scruple Node Enclosure',
      summary: 'CNC-milled passive heatsink case for silent RandomX mini-PCs.',
      description: '## Included\n- CNC body\n- Thermal pads\n- Brass screws',
      listingType: 'physical',
      category: 'hardware-electronics',
      priceGrains: 125_000_000, // 1.25 XSL
      acceptedRails: ['xsl-ecash', 'xsl-l1'],
      status: 'active',
      stock: 8,
      condition: 'new',
      location: 'Austin, TX',
      turnaround: 'Ships in 2 business days',
      images: ['/media/' + 'c'.repeat(64) + '.webp'],
      shippingZones: [
        {
          id: 'us-domestic',
          name: 'US Tracked',
          priceGrains: 10_000_000,
          regions: ['US'],
          eta: '3-5 business days',
        },
        {
          id: 'worldwide',
          name: 'International Priority',
          priceGrains: 25_000_000,
          regions: ['CA', 'EU', 'UK', 'JP'],
          eta: '7-14 business days',
        },
      ],
      specs: [
        { label: 'Material', value: '6061-T6 Aluminum' },
        { label: 'Weight', value: '640g' },
      ],
      ecashMints: ['https://scruple.grownostr.org'],
      tags: ['hardware', 'node', 'cnc'],
    });

    // Standard public listing omits NIP-70 ["-"] by default for Nostr interop
    expect(hasProtectedTag({ tags: physicalTmpl.tags })).toBe(false);
    expect(physicalTmpl.tags).toContainEqual(['price', '1.25', 'XSL']);
    expect(physicalTmpl.tags).toContainEqual(['price_grains', '125000000']);

    const signed = finalizeEvent(physicalTmpl, merchantSk);
    const parsed = parseListingEvent(signed);
    expect(parsed).not.toBeNull();
    expect(parsed!.addressTag).toBe(listingAddressTag(merchantPk, 'scruple-node-enclosure'));
    expect(parseListingAddressTag(parsed!.addressTag)).toEqual({
      kind: 30402,
      pubkey: merchantPk,
      slug: 'scruple-node-enclosure',
    });
    expect(parsed!.priceGrains).toBe(125_000_000);
    expect(parsed!.priceXsl).toBe('1.25');
    expect(parsed!.stock).toBe(8);
    expect(parsed!.condition).toBe('new');
    expect(parsed!.shippingZones).toHaveLength(2);
    expect(parsed!.shippingZones[1].regions).toEqual(['CA', 'EU', 'UK', 'JP']);
    expect(parsed!.specs).toEqual([
      { label: 'Material', value: '6061-T6 Aluminum' },
      { label: 'Weight', value: '640g' },
    ]);

    // Fixed service listing with deliverables & unlimited stock
    const serviceTmpl = buildListingTemplate({
      slug: 'rust-crate-security-review',
      title: 'Fixed-Scope Rust Crate Security Audit (up to 2,500 LOC)',
      description: 'Line-by-line audit with threat model and PR fixes.',
      listingType: 'service',
      category: 'code-review-audit',
      priceGrains: 500_000_000, // 5 XSL
      acceptedRails: ['xsl-ecash'],
      turnaround: '5 business days',
      deliverables: ['Signed PDF audit report', 'Reproduction PoC tests', 'Follow-up re-review'],
      requirements: 'Share repository commit hash and target build flags.',
      tags: ['rust', 'security', 'audit'],
    });
    const parsedService = parseListingEvent(finalizeEvent(serviceTmpl, merchantSk));
    expect(parsedService!.stock).toBeNull();
    expect(parsedService!.deliverables).toHaveLength(3);
    expect(parsedService!.requirements).toContain('commit hash');

    // External NIP-99 interop event with only ["price", "0.75", "XSL"] (no price_grains tag)
    const externalNip99 = finalizeEvent(
      {
        kind: NOSTR_KINDS.LISTING,
        created_at: 1700000100,
        tags: [
          ['d', 'ext-item'],
          ['title', 'External NIP-99 Item'],
          ['price', '0.75', 'XSL'],
        ],
        content: 'Posted from another client.',
      },
      merchantSk,
    );
    const parsedExt = parseListingEvent(externalNip99);
    expect(parsedExt?.priceGrains).toBe(75_000_000);
    expect(parsedExt?.acceptedRails).toEqual(['xsl-ecash', 'xsl-l1']);

    // On-chain-only and dual-rail listings parse cleanly; legacy static xsl_address is stripped
    const l1OnlyListing = finalizeEvent(
      {
        kind: NOSTR_KINDS.LISTING,
        created_at: 1700000100,
        tags: [
          ['d', 'l1-only-item'],
          ['title', 'On-Chain Only Item'],
          ['price', '1.0', 'XSL'],
          ['rail', 'xsl-l1'],
          ['xsl_address', merchantAddr],
        ],
        content: 'On-chain only',
      },
      merchantSk,
    );
    const parsedL1Only = parseListingEvent(l1OnlyListing);
    expect(parsedL1Only?.acceptedRails).toEqual(['xsl-l1']);
    expect(parsedL1Only?.xslAddress).toBeNull();

    const dualRailListing = finalizeEvent(
      {
        kind: NOSTR_KINDS.LISTING,
        created_at: 1700000100,
        tags: [
          ['d', 'dual-rail-item'],
          ['title', 'Dual Rail Item'],
          ['price', '1.0', 'XSL'],
          ['rail', 'xsl-l1'],
          ['rail', 'xsl-ecash'],
        ],
        content: 'Dual rail',
      },
      merchantSk,
    );
    expect(parseListingEvent(dualRailListing)?.acceptedRails).toEqual(['xsl-l1', 'xsl-ecash']);

    // Validation catches bad inputs including static xslAddress & unsupported rails
    expect(
      validateListingInput({
        slug: 'bad slug!',
        title: 'Valid Title',
        description: 'desc',
        listingType: 'physical',
        category: 'home-goods',
        priceGrains: 1000,
        acceptedRails: ['xsl-ecash'],
      }).ok,
    ).toBe(false);
    expect(
      validateListingInput({
        slug: 'ok-slug',
        title: 'Valid Title',
        description: 'desc',
        listingType: 'physical',
        category: 'nonexistent-category',
        priceGrains: 1000,
        acceptedRails: ['xsl-ecash'],
      }).ok,
    ).toBe(false);
    expect(
      validateListingInput({
        slug: 'l1-allowed',
        title: 'Valid On-Chain Listing',
        description: 'desc',
        listingType: 'physical',
        category: 'food-coffee-tea',
        priceGrains: 100_000,
        acceptedRails: ['xsl-l1'],
      }).ok,
    ).toBe(true);
    expect(
      validateListingInput({
        slug: 'static-addr-rejected',
        title: 'Static Address Attempt',
        description: 'desc',
        listingType: 'physical',
        category: 'food-coffee-tea',
        priceGrains: 100_000,
        acceptedRails: ['xsl-l1'],
        xslAddress: merchantAddr,
      }).ok,
    ).toBe(false);
    expect(
      validateListingInput({
        slug: 'bad-rail',
        title: 'Bad Rail Listing',
        description: 'desc',
        listingType: 'physical',
        category: 'food-coffee-tea',
        priceGrains: 100_000,
        acceptedRails: ['btc-ln' as unknown as 'xsl-ecash'],
      }).ok,
    ).toBe(false);
  });

  it('enforces privacy invariants on OrderReceipt (kind: 30403) and parses Reviews (30404) & Replies (30405)', () => {
    const listingAddr = listingAddressTag(merchantPk, 'scruple-node-enclosure');
    const receiptTmpl = buildOrderReceiptTemplate({
      orderId: 'ord-2026-001',
      counterpartyPubkey: merchantPk,
      listingAddress: listingAddr,
      role: 'buyer',
    });

    // Privacy check: zero amounts, addresses, txids, or body content
    expect(receiptTmpl.content).toBe('');
    const tagNames = receiptTmpl.tags.map((t) => t[0]);
    expect(tagNames).toEqual(['d', 'p', 'a', 'role', 'outcome', 'client']);
    const signedReceipt = finalizeEvent(receiptTmpl, buyerSk);
    const parsedReceipt = parseOrderReceiptEvent(signedReceipt);
    expect(parsedReceipt).not.toBeNull();
    expect(parsedReceipt!.orderId).toBe('ord-2026-001');
    expect(parsedReceipt!.role).toBe('buyer');
    expect(parsedReceipt!.listingAddress).toBe(listingAddr);

    // Review (kind: 30404)
    const reviewTmpl = buildReviewTemplate({
      merchantPubkey: merchantPk,
      listingAddress: listingAddr,
      orderId: 'ord-2026-001',
      rating: 5,
      tags: ['fast-shipping', 'well-packaged', 'smooth-ecash'],
      content: 'Machining tolerances are spotless and eCash checkout took seconds.',
    });
    const signedReview = finalizeEvent(reviewTmpl, buyerSk);
    const parsedReview = parseReviewEvent(signedReview);
    expect(parsedReview).not.toBeNull();
    expect(parsedReview!.rating).toBe(5);
    expect(parsedReview!.sentiment).toBe('positive');
    expect(parsedReview!.kindType).toBe('review');
    expect(parsedReview!.orderId).toBe('ord-2026-001');
    expect(parsedReview!.tags).toEqual(['fast-shipping', 'well-packaged', 'smooth-ecash']);

    // Review mismatched merchant vs listingAddress rejected
    expect(
      validateReviewInput({
        merchantPubkey: buyerPk,
        listingAddress: listingAddr,
        rating: 4,
        content: 'Mismatch',
      }).ok,
    ).toBe(false);

    // Merchant Review Reply (kind: 30405)
    const replyTmpl = buildReviewReplyTemplate({
      reviewEventId: signedReview.id,
      reviewerPubkey: buyerPk,
      listingAddress: listingAddr,
      content: 'Thank you for the order — glad the enclosure arrived safely!',
    });
    const signedReply = finalizeEvent(replyTmpl, merchantSk);
    const parsedReply = parseReviewReplyEvent(signedReply);
    expect(parsedReply).not.toBeNull();
    expect(parsedReply!.reviewEventId).toBe(signedReview.id);
    expect(parsedReply!.reviewerPubkey).toBe(buyerPk);
    expect(parsedReply!.pubkey).toBe(merchantPk);
  });
});
