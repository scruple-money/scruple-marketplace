import {
  getCategoryBySlug,
  type CategoryGroup,
  type ListingType,
  type MarketplaceListing,
  type ScrupleRail,
} from './marketplace.js';
import { normalizePubkey } from './nostr.js';
import type { ReputationSummary } from './reputation.js';

export const LISTING_SORT_OPTIONS = [
  'newest',
  'price_asc',
  'price_desc',
  'top_rated',
  'most_reviewed',
] as const;
export type ListingSortOption = (typeof LISTING_SORT_OPTIONS)[number];

export interface ListingSearchQuery {
  query?: string;
  listingType?: ListingType | 'all';
  categoryGroup?: CategoryGroup | 'all';
  category?: string | 'all';
  rail?: ScrupleRail | 'all';
  minGrains?: number | null;
  maxGrains?: number | null;
  inStockOnly?: boolean;
  includePausedOrSold?: boolean;
  minRating?: number | null;
  merchantPubkey?: string | null;
  tag?: string | null;
  sort?: ListingSortOption;
}

export interface ListingSearchContext {
  merchantNames?: ReadonlyMap<string, string> | Record<string, string>;
  merchantReputations?:
    | ReadonlyMap<string, ReputationSummary>
    | Record<string, ReputationSummary>;
  listingReputations?:
    | ReadonlyMap<string, ReputationSummary>
    | Record<string, ReputationSummary>;
}

function lookupMapOrRecord<T>(
  source: ReadonlyMap<string, T> | Record<string, T> | undefined,
  key: string,
): T | undefined {
  if (!source) return undefined;
  if (source instanceof Map) return source.get(key);
  return (source as Record<string, T>)[key];
}

function getEffectiveReputation(
  listing: MarketplaceListing,
  context?: ListingSearchContext,
): ReputationSummary | undefined {
  const listingRep = lookupMapOrRecord(context?.listingReputations, listing.addressTag);
  if (listingRep && listingRep.totalReviews > 0) return listingRep;
  return lookupMapOrRecord(context?.merchantReputations, listing.pubkey);
}

function buildSearchHaystack(
  listing: MarketplaceListing,
  merchantName: string | undefined,
): string {
  const category = getCategoryBySlug(listing.category);
  const parts: string[] = [
    listing.title,
    listing.summary,
    listing.description,
    listing.slug,
    listing.category,
    category?.name ?? '',
    listing.listingType,
    listing.location ?? '',
    listing.turnaround ?? '',
    listing.condition ?? '',
    merchantName ?? '',
    ...listing.tags,
    ...listing.deliverables,
  ];
  for (const s of listing.specs) {
    parts.push(s.label, s.value);
  }
  return parts.join(' ').toLowerCase();
}

/**
 * Filter and sort marketplace listings client-side with support for full-text multi-term
 * search, physical/digital/service filters, category groups, Scruple payment rails,
 * grain price ranges, stock availability, merchant/listing reputation floors, and sorting.
 */
export function filterAndSortListings(
  listings: readonly MarketplaceListing[],
  query: ListingSearchQuery = {},
  context?: ListingSearchContext,
): MarketplaceListing[] {
  const terms = (query.query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const normMerchantFilter = query.merchantPubkey
    ? normalizePubkey(query.merchantPubkey)
    : null;
  const normTagFilter = query.tag?.trim().toLowerCase() || null;
  const normCategoryFilter =
    query.category && query.category !== 'all'
      ? query.category.trim().toLowerCase()
      : null;

  const filtered = listings.filter((listing) => {
    if (!query.includePausedOrSold && listing.status !== 'active') {
      return false;
    }

    if (query.listingType && query.listingType !== 'all' && listing.listingType !== query.listingType) {
      return false;
    }

    if (query.categoryGroup && query.categoryGroup !== 'all') {
      const cat = getCategoryBySlug(listing.category);
      const effectiveGroup =
        cat?.group ?? (listing.listingType === 'physical' ? 'physical' : 'digital-service');
      if (effectiveGroup !== query.categoryGroup) {
        return false;
      }
    }

    if (normCategoryFilter && listing.category !== normCategoryFilter) {
      return false;
    }

    if (query.rail && query.rail !== 'all' && !listing.acceptedRails.includes(query.rail)) {
      return false;
    }

    if (
      query.minGrains !== undefined &&
      query.minGrains !== null &&
      Number.isFinite(query.minGrains) &&
      listing.priceGrains < query.minGrains
    ) {
      return false;
    }

    if (
      query.maxGrains !== undefined &&
      query.maxGrains !== null &&
      Number.isFinite(query.maxGrains) &&
      listing.priceGrains > query.maxGrains
    ) {
      return false;
    }

    if (query.inStockOnly && listing.stock !== null && listing.stock <= 0) {
      return false;
    }

    if (normMerchantFilter && listing.pubkey !== normMerchantFilter) {
      return false;
    }

    if (normTagFilter && !listing.tags.includes(normTagFilter)) {
      return false;
    }

    if (
      query.minRating !== undefined &&
      query.minRating !== null &&
      Number.isFinite(query.minRating) &&
      query.minRating > 0
    ) {
      const rep = getEffectiveReputation(listing, context);
      if (!rep || rep.totalReviews === 0 || rep.averageRating < query.minRating) {
        return false;
      }
    }

    if (terms.length > 0) {
      const merchantName = lookupMapOrRecord(context?.merchantNames, listing.pubkey);
      const haystack = buildSearchHaystack(listing, merchantName);
      for (const term of terms) {
        if (!haystack.includes(term)) return false;
      }
    }

    return true;
  });

  const sort: ListingSortOption = query.sort ?? 'newest';

  return filtered.sort((a, b) => {
    switch (sort) {
      case 'price_asc':
        if (a.priceGrains !== b.priceGrains) return a.priceGrains - b.priceGrains;
        return b.publishedAt - a.publishedAt;

      case 'price_desc':
        if (a.priceGrains !== b.priceGrains) return b.priceGrains - a.priceGrains;
        return b.publishedAt - a.publishedAt;

      case 'top_rated': {
        const repA = getEffectiveReputation(a, context);
        const repB = getEffectiveReputation(b, context);
        const avgA = repA && repA.totalReviews > 0 ? repA.averageRating : -1;
        const avgB = repB && repB.totalReviews > 0 ? repB.averageRating : -1;
        if (avgB !== avgA) return avgB - avgA;
        const revA = repA?.totalReviews ?? 0;
        const revB = repB?.totalReviews ?? 0;
        if (revB !== revA) return revB - revA;
        const verA = repA?.verifiedOrderCount ?? 0;
        const verB = repB?.verifiedOrderCount ?? 0;
        if (verB !== verA) return verB - verA;
        return b.publishedAt - a.publishedAt;
      }

      case 'most_reviewed': {
        const repA = getEffectiveReputation(a, context);
        const repB = getEffectiveReputation(b, context);
        const revA = repA?.totalReviews ?? 0;
        const revB = repB?.totalReviews ?? 0;
        if (revB !== revA) return revB - revA;
        const avgA = repA?.averageRating ?? 0;
        const avgB = repB?.averageRating ?? 0;
        if (avgB !== avgA) return avgB - avgA;
        return b.publishedAt - a.publishedAt;
      }

      case 'newest':
      default:
        if (b.publishedAt !== a.publishedAt) return b.publishedAt - a.publishedAt;
        if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
        return a.id.localeCompare(b.id);
    }
  });
}
