import {
  parseListingAddressTag,
  type MarketplaceReview,
  type OrderReceipt,
} from './marketplace.js';
import { normalizePubkey } from './nostr.js';

export interface VerifiedOrderRecord {
  orderId: string;
  listingAddress: string;
  buyerPubkey: string;
  merchantPubkey: string;
  buyerReceiptId: string;
  sellerReceiptId: string;
  verifiedAt: number;
}

export interface ReputationSummary {
  /** Mean 1–5 star rating rounded to 2 decimal places (`0` when `totalReviews === 0`). */
  averageRating: number;
  totalReviews: number;
  verifiedReviews: number;
  disputeCount: number;
  verifiedOrderCount: number;
  /** Integer 0–100 percentage of reviews rated >= 4 stars (`0` when `totalReviews === 0`). */
  positivePercent: number;
  starCounts: { 1: number; 2: number; 3: number; 4: number; 5: number };
  topTags: Array<{ tag: string; count: number }>;
}

/**
 * Deduplicate addressable `OrderReceipt` events by `(pubkey, orderId)`, keeping newest `createdAt`.
 */
function dedupeReceipts(receipts: readonly OrderReceipt[]): OrderReceipt[] {
  const latest = new Map<string, OrderReceipt>();
  for (const r of receipts) {
    if (!r || !r.orderId || !r.pubkey) continue;
    const key = `${r.pubkey}:${r.orderId}`;
    const prev = latest.get(key);
    if (!prev || r.createdAt > prev.createdAt || (r.createdAt === prev.createdAt && r.id < prev.id)) {
      latest.set(key, r);
    }
  }
  return Array.from(latest.values());
}

/**
 * Deduplicate addressable `MarketplaceReview` events by `(pubkey, reviewId)`, keeping newest `createdAt`.
 */
export function dedupeReviews(reviews: readonly MarketplaceReview[]): MarketplaceReview[] {
  const latest = new Map<string, MarketplaceReview>();
  for (const r of reviews) {
    if (!r || !r.reviewId || !r.pubkey) continue;
    const key = `${r.pubkey}:${r.reviewId}`;
    const prev = latest.get(key);
    if (!prev || r.createdAt > prev.createdAt || (r.createdAt === prev.createdAt && r.id < prev.id)) {
      latest.set(key, r);
    }
  }
  return Array.from(latest.values());
}

/**
 * Compute the set of mutually verified completed orders from public `kind: 30403` receipts.
 * An order is verified ONLY when both buyer and seller publish matching receipts for the
 * same `orderId` and `listingAddress`, naming each other as `counterpartyPubkey`, with
 * distinct keys (`buyer !== seller`) and the seller matching the listing's merchant pubkey.
 */
export function computeVerifiedOrderSet(
  receipts: readonly OrderReceipt[],
): Map<string, VerifiedOrderRecord> {
  const deduped = dedupeReceipts(receipts);
  const byOrderId = new Map<string, OrderReceipt[]>();
  for (const r of deduped) {
    if (r.outcome !== 'completed') continue;
    const list = byOrderId.get(r.orderId);
    if (list) list.push(r);
    else byOrderId.set(r.orderId, [r]);
  }

  const verified = new Map<string, VerifiedOrderRecord>();
  for (const [orderId, list] of byOrderId.entries()) {
    if (list.length < 2) continue;

    const buyers = list.filter((r) => r.role === 'buyer');
    const sellers = list.filter((r) => r.role === 'seller');

    let matched: VerifiedOrderRecord | null = null;
    for (const seller of sellers) {
      const parsedCoord = parseListingAddressTag(seller.listingAddress);
      if (!parsedCoord || parsedCoord.pubkey !== seller.pubkey) continue;

      for (const buyer of buyers) {
        if (buyer.pubkey === seller.pubkey) continue;
        if (buyer.listingAddress !== seller.listingAddress) continue;
        if (buyer.counterpartyPubkey !== seller.pubkey) continue;
        if (seller.counterpartyPubkey !== buyer.pubkey) continue;

        matched = {
          orderId,
          listingAddress: seller.listingAddress,
          buyerPubkey: buyer.pubkey,
          merchantPubkey: seller.pubkey,
          buyerReceiptId: buyer.id,
          sellerReceiptId: seller.id,
          verifiedAt: Math.max(buyer.createdAt, seller.createdAt),
        };
        break;
      }
      if (matched) break;
    }

    if (matched) {
      verified.set(orderId, matched);
    }
  }

  return verified;
}

/** Returns true if `review` is backed by a mutually verified `kind: 30403` order receipt pair. */
export function isReviewVerified(
  review: MarketplaceReview,
  verifiedOrders: ReadonlyMap<string, VerifiedOrderRecord>,
): boolean {
  if (!review.orderId) return false;
  const record = verifiedOrders.get(review.orderId);
  if (!record) return false;
  if (record.buyerPubkey !== review.pubkey) return false;
  if (record.merchantPubkey !== review.merchantPubkey) return false;
  if (review.listingAddress && record.listingAddress !== review.listingAddress) return false;
  return true;
}

function summarizeReputation(
  filteredReviews: readonly MarketplaceReview[],
  verifiedOrders: ReadonlyMap<string, VerifiedOrderRecord>,
  verifiedOrderCount: number,
): ReputationSummary {
  const starCounts: { 1: number; 2: number; 3: number; 4: number; 5: number } = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };
  const tagFreq = new Map<string, number>();

  let ratingSum = 0;
  let verifiedReviews = 0;
  let disputeCount = 0;
  let positiveCount = 0;

  for (const rev of filteredReviews) {
    ratingSum += rev.rating;
    starCounts[rev.rating] += 1;
    if (rev.rating >= 4) positiveCount += 1;
    if (rev.kindType === 'dispute') disputeCount += 1;
    if (isReviewVerified(rev, verifiedOrders)) verifiedReviews += 1;
    for (const tag of rev.tags) {
      tagFreq.set(tag, (tagFreq.get(tag) ?? 0) + 1);
    }
  }

  const totalReviews = filteredReviews.length;
  const averageRating =
    totalReviews > 0 ? Math.round((ratingSum / totalReviews) * 100) / 100 : 0;
  const positivePercent =
    totalReviews > 0 ? Math.round((positiveCount / totalReviews) * 100) : 0;

  const topTags = Array.from(tagFreq.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag.localeCompare(b.tag)))
    .slice(0, 8);

  return {
    averageRating,
    totalReviews,
    verifiedReviews,
    disputeCount,
    verifiedOrderCount,
    positivePercent,
    starCounts,
    topTags,
  };
}

/** Compute aggregate reputation for a merchant pubkey (excluding any self-reviews). */
export function computeMerchantReputation(
  merchantPubkey: string,
  reviews: readonly MarketplaceReview[],
  verifiedOrders: ReadonlyMap<string, VerifiedOrderRecord>,
): ReputationSummary {
  const normMerchant = normalizePubkey(merchantPubkey);
  if (!normMerchant) {
    return summarizeReputation([], verifiedOrders, 0);
  }

  const deduped = dedupeReviews(reviews);
  const matching = deduped.filter(
    (r) => r.merchantPubkey === normMerchant && r.pubkey !== normMerchant,
  );

  let verifiedOrderCount = 0;
  for (const rec of verifiedOrders.values()) {
    if (rec.merchantPubkey === normMerchant) verifiedOrderCount += 1;
  }

  return summarizeReputation(matching, verifiedOrders, verifiedOrderCount);
}

/** Compute aggregate reputation for a specific listing coordinate (`30402:<pubkey>:<slug>`). */
export function computeListingReputation(
  listingRef: string,
  reviews: readonly MarketplaceReview[],
  verifiedOrders: ReadonlyMap<string, VerifiedOrderRecord>,
): ReputationSummary {
  const parsed = parseListingAddressTag(listingRef);
  if (!parsed) {
    return summarizeReputation([], verifiedOrders, 0);
  }
  const canonicalRef = `${parsed.kind}:${parsed.pubkey}:${parsed.slug}`;

  const deduped = dedupeReviews(reviews);
  const matching = deduped.filter(
    (r) => r.listingAddress === canonicalRef && r.pubkey !== parsed.pubkey,
  );

  let verifiedOrderCount = 0;
  for (const rec of verifiedOrders.values()) {
    if (rec.listingAddress === canonicalRef) verifiedOrderCount += 1;
  }

  return summarizeReputation(matching, verifiedOrders, verifiedOrderCount);
}
