import {
  NOSTR_KINDS,
  getAllTagValues,
  getTagValue,
  isListingStatus,
  isListingType,
  isPhysicalCondition,
  isScrupleRail,
  isValidCategorySlug,
  isValidMediaUrl,
  isValidMintUrl,
  parseListingAddressTag,
  parseListingEvent,
  parseOrderReceiptEvent,
  parseReviewEvent,
  parseReviewReplyEvent,
  parseStallEvent,
  validateListingInput,
  validateOrderReceiptInput,
  validateReviewInput,
  validateReviewReplyInput,
  validateStallInput,
  type NostrEvent,
} from '@scruple-marketplace/shared';

export type MarketplaceEventValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;
const POSITIVE_INT_RE = /^\d+$/;

/**
 * Forbidden tag names on `kind: 30403` public order receipts to guarantee
 * strict privacy isolation (no amounts, txids, addresses, ecash, or shipping PII).
 */
const ORDER_RECEIPT_FORBIDDEN_TAGS = new Set<string>([
  'amount',
  'amount_grains',
  'grains',
  'total',
  'total_grains',
  'price',
  'price_grains',
  'unit_price',
  'unit_price_grains',
  'shipping',
  'shipping_grains',
  'shipping_address',
  'txid',
  'tx',
  'tx_hash',
  'transaction',
  'address',
  'xsl_address',
  'payment_address',
  'ecash',
  'scash',
  'ecash_token',
  'token',
  'mint',
  'ecash_mint',
  'tracking',
  'tracking_number',
  'email',
  'phone',
  'brief',
  'notes',
]);

const LEAKED_SECRET_VALUE_RE = /\b(?:scashA[A-Za-z0-9_-]{8,}|(?:t|d)?xsl1[pz][02-9ac-hj-np-z]{20,}|xsl[12]:[0-9a-fA-F]{64})\b/i;

function validateStallEvent(event: NostrEvent): MarketplaceEventValidationResult {
  const dTag = getTagValue(event.tags, 'd');
  if (!dTag) {
    return { ok: false, reason: 'invalid: merchant stall (kind 30017) requires a d tag' };
  }

  for (const rail of getAllTagValues(event.tags, 'rail')) {
    if (!isScrupleRail(rail)) {
      return {
        ok: false,
        reason: `invalid: unsupported payment rail "${rail}" on kind 30017 (allowed: xsl-ecash, xsl-l1)`,
      };
    }
  }

  if (getAllTagValues(event.tags, 'xsl_address').some((v) => v.trim().length > 0)) {
    return {
      ok: false,
      reason:
        'invalid: static xsl_address tags are not allowed on kind 30017 to prevent address reuse; provide a fresh address privately per order',
    };
  }

  const parsed = parseStallEvent(event);
  if (!parsed) {
    return { ok: false, reason: 'invalid: malformed merchant stall (kind 30017)' };
  }
  const rawBanner = getTagValue(event.tags, 'banner');
  if (rawBanner && !isValidMediaUrl(rawBanner)) {
    return { ok: false, reason: 'invalid: invalid banner URL on kind 30017' };
  }
  const rawAvatar = getTagValue(event.tags, 'avatar');
  if (rawAvatar && !isValidMediaUrl(rawAvatar)) {
    return { ok: false, reason: 'invalid: invalid avatar URL on kind 30017' };
  }
  for (const mint of getAllTagValues(event.tags, 'ecash_mint')) {
    if (!isValidMintUrl(mint)) {
      return { ok: false, reason: 'invalid: invalid ecash_mint URL on kind 30017' };
    }
  }

  const checked = validateStallInput({
    stallId: parsed.stallId,
    name: parsed.name,
    tagline: parsed.tagline,
    description: parsed.description,
    bannerUrl: parsed.bannerUrl,
    avatarUrl: parsed.avatarUrl,
    location: parsed.location,
    shippingOrigin: parsed.shippingOrigin,
    shippingPolicy: parsed.shippingPolicy,
    returnPolicy: parsed.returnPolicy,
    responseTime: parsed.responseTime,
    acceptedRails: parsed.acceptedRails,
    xslAddress: parsed.xslAddress,
    ecashMints: parsed.ecashMints,
    website: parsed.website,
  });
  if (!checked.ok) {
    return { ok: false, reason: `invalid: ${checked.error}` };
  }

  return { ok: true };
}

function validateListingEvent(event: NostrEvent): MarketplaceEventValidationResult {
  for (const rail of getAllTagValues(event.tags, 'rail')) {
    if (!isScrupleRail(rail)) {
      return {
        ok: false,
        reason: `invalid: unsupported payment rail "${rail}" on kind 30402 (allowed: xsl-ecash, xsl-l1)`,
      };
    }
  }

  if (getAllTagValues(event.tags, 'xsl_address').some((v) => v.trim().length > 0)) {
    return {
      ok: false,
      reason:
        'invalid: static xsl_address tags are not allowed on kind 30402 to prevent address reuse; provide a fresh address privately per order',
    };
  }

  const parsed = parseListingEvent(event);
  if (!parsed) {
    return {
      ok: false,
      reason: 'invalid: malformed listing (kind 30402): requires valid d, title, and price',
    };
  }

  const rawType = getTagValue(event.tags, 'type');
  if (rawType !== null && !isListingType(rawType)) {
    return { ok: false, reason: `invalid: unknown listing type "${rawType}" on kind 30402` };
  }

  const rawCategory = getTagValue(event.tags, 'category');
  if (rawCategory !== null && !isValidCategorySlug(rawCategory)) {
    return { ok: false, reason: `invalid: unknown marketplace category "${rawCategory}" on kind 30402` };
  }

  const rawStatus = getTagValue(event.tags, 'status');
  if (rawStatus !== null && !isListingStatus(rawStatus)) {
    return { ok: false, reason: `invalid: invalid listing status "${rawStatus}" on kind 30402` };
  }

  const rawCondition = getTagValue(event.tags, 'condition');
  if (rawCondition !== null && !isPhysicalCondition(rawCondition)) {
    return { ok: false, reason: `invalid: invalid physical condition "${rawCondition}" on kind 30402` };
  }

  const rawPriceGrains = getTagValue(event.tags, 'price_grains');
  if (rawPriceGrains !== null) {
    const n = POSITIVE_INT_RE.test(rawPriceGrains) ? Number(rawPriceGrains) : NaN;
    if (!Number.isSafeInteger(n) || n <= 0) {
      return { ok: false, reason: 'invalid: price_grains must be a positive integer on kind 30402' };
    }
  }

  const rawStock = getTagValue(event.tags, 'stock');
  if (rawStock !== null) {
    const n = POSITIVE_INT_RE.test(rawStock) ? Number(rawStock) : NaN;
    if (!Number.isSafeInteger(n) || n < 0) {
      return { ok: false, reason: 'invalid: stock must be a non-negative integer on kind 30402' };
    }
  }

  const rawImages = getAllTagValues(event.tags, 'image');
  if (rawImages.length > 12) {
    return { ok: false, reason: 'invalid: listings support at most 12 images' };
  }
  for (const img of rawImages) {
    if (!isValidMediaUrl(img)) {
      return { ok: false, reason: 'invalid: invalid listing image URL on kind 30402' };
    }
  }

  for (const mint of getAllTagValues(event.tags, 'ecash_mint')) {
    if (!isValidMintUrl(mint)) {
      return { ok: false, reason: 'invalid: invalid ecash_mint URL on kind 30402' };
    }
  }

  const checked = validateListingInput({
    slug: parsed.slug,
    title: parsed.title,
    summary: parsed.summary,
    description: parsed.description,
    listingType: parsed.listingType,
    category: parsed.category,
    priceGrains: parsed.priceGrains,
    acceptedRails: parsed.acceptedRails,
    status: parsed.status,
    stock: parsed.stock,
    condition: parsed.condition,
    location: parsed.location,
    turnaround: parsed.turnaround,
    images: parsed.images,
    shippingZones: parsed.shippingZones,
    deliverables: parsed.deliverables,
    requirements: parsed.requirements,
    specs: parsed.specs,
    xslAddress: parsed.xslAddress,
    ecashMints: parsed.ecashMints,
    tags: parsed.tags,
    stallId: parsed.stallId,
    publishedAt: parsed.publishedAt,
  });
  if (!checked.ok) {
    return { ok: false, reason: `invalid: ${checked.error}` };
  }

  return { ok: true };
}

function validateOrderReceiptEvent(event: NostrEvent): MarketplaceEventValidationResult {
  // Strict privacy invariant: empty content, zero amount/txid/address/ecash tags or values
  if (event.content.trim().length > 0) {
    return {
      ok: false,
      reason: 'invalid: order receipt (kind 30403) must have empty content to preserve privacy',
    };
  }

  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.length === 0) continue;
    const name = tag[0].toLowerCase();
    if (ORDER_RECEIPT_FORBIDDEN_TAGS.has(name)) {
      return {
        ok: false,
        reason: `invalid: order receipt (kind 30403) forbids private tag "${tag[0]}"`,
      };
    }
    for (let i = 1; i < tag.length; i += 1) {
      if (LEAKED_SECRET_VALUE_RE.test(tag[i])) {
        return {
          ok: false,
          reason:
            'invalid: order receipt (kind 30403) must not contain Scruple addresses or eCash tokens',
        };
      }
    }
  }

  const parsed = parseOrderReceiptEvent(event);
  if (!parsed) {
    return { ok: false, reason: 'invalid: malformed order receipt (kind 30403)' };
  }

  if (parsed.pubkey === parsed.counterpartyPubkey) {
    return {
      ok: false,
      reason: 'invalid: order receipt (kind 30403) counterparty must differ from author',
    };
  }

  const checked = validateOrderReceiptInput({
    orderId: parsed.orderId,
    counterpartyPubkey: parsed.counterpartyPubkey,
    listingAddress: parsed.listingAddress,
    role: parsed.role,
    outcome: parsed.outcome,
  });
  if (!checked.ok) {
    return { ok: false, reason: `invalid: ${checked.error}` };
  }

  return { ok: true };
}

function validateReviewEvent(event: NostrEvent): MarketplaceEventValidationResult {
  const parsed = parseReviewEvent(event);
  if (!parsed) {
    return { ok: false, reason: 'invalid: malformed review (kind 30404)' };
  }

  const rawCoord = getTagValue(event.tags, 'a');
  if (rawCoord !== null) {
    const parsedCoord = parseListingAddressTag(rawCoord);
    if (!parsedCoord || parsedCoord.pubkey !== parsed.merchantPubkey) {
      return {
        ok: false,
        reason: 'invalid: review a tag must be a valid listing coordinate for merchantPubkey',
      };
    }
  }

  const checked = validateReviewInput({
    reviewId: parsed.reviewId,
    merchantPubkey: parsed.merchantPubkey,
    listingAddress: parsed.listingAddress,
    orderId: parsed.orderId,
    rating: parsed.rating,
    kindType: parsed.kindType,
    tags: parsed.tags,
    content: parsed.content,
  });
  if (!checked.ok) {
    return { ok: false, reason: `invalid: ${checked.error}` };
  }

  return { ok: true };
}

function validateReviewReplyEvent(event: NostrEvent): MarketplaceEventValidationResult {
  const parsed = parseReviewReplyEvent(event);
  if (!parsed) {
    return { ok: false, reason: 'invalid: malformed review reply (kind 30405)' };
  }

  const rawCoord = getTagValue(event.tags, 'a');
  if (rawCoord !== null && !parseListingAddressTag(rawCoord)) {
    return {
      ok: false,
      reason: 'invalid: review reply a tag must be a valid 30402:<pubkey>:<slug> coordinate',
    };
  }

  const checked = validateReviewReplyInput({
    reviewEventId: parsed.reviewEventId,
    reviewerPubkey: parsed.reviewerPubkey,
    listingAddress: parsed.listingAddress,
    content: parsed.content,
  });
  if (!checked.ok) {
    return { ok: false, reason: `invalid: ${checked.error}` };
  }

  return { ok: true };
}

/**
 * Validate Scruple Marketplace event schemas on relay write (`EVENT`) so corrupt
 * spam and privacy-violating `kind: 30403` receipts are rejected cleanly.
 */
export function validateMarketplaceEvent(event: NostrEvent): MarketplaceEventValidationResult {
  switch (event.kind) {
    case NOSTR_KINDS.METADATA: {
      try {
        const meta = JSON.parse(event.content) as unknown;
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
          return { ok: false, reason: 'invalid: kind 0 metadata content must be a JSON object' };
        }
      } catch {
        return { ok: false, reason: 'invalid: kind 0 metadata content must be valid JSON' };
      }
      return { ok: true };
    }

    case NOSTR_KINDS.DELETION: {
      const hasTarget = event.tags.some(
        (tag) =>
          tag.length >= 2 &&
          ((tag[0] === 'e' && LOWER_HEX_64_RE.test(tag[1])) ||
            (tag[0] === 'a' && tag[1].split(':').length >= 3)),
      );
      if (!hasTarget) {
        return {
          ok: false,
          reason: 'invalid: deletion (kind 5) requires at least one valid e or a tag',
        };
      }
      return { ok: true };
    }

    case NOSTR_KINDS.GIFT_WRAP: {
      const hasRecipient = event.tags.some(
        (tag) => tag.length >= 2 && tag[0] === 'p' && LOWER_HEX_64_RE.test(tag[1]),
      );
      if (!hasRecipient) {
        return {
          ok: false,
          reason: 'invalid: gift wrap must specify a valid recipient p tag',
        };
      }
      return { ok: true };
    }

    case NOSTR_KINDS.MERCHANT_STALL:
      return validateStallEvent(event);

    case NOSTR_KINDS.LISTING:
      return validateListingEvent(event);

    case NOSTR_KINDS.ORDER_RECEIPT:
      return validateOrderReceiptEvent(event);

    case NOSTR_KINDS.REVIEW:
      return validateReviewEvent(event);

    case NOSTR_KINDS.REVIEW_REPLY:
      return validateReviewReplyEvent(event);

    default:
      return { ok: true };
  }
}
