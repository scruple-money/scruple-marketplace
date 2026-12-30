import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  filterAndSortListings,
  getCategoryBySlug,
  isListingType,
  isValidCategorySlug,
  parseXslToSafeGrains,
  SCRUPLE_SYMBOL,
  type ListingSortOption,
  type MarketplaceListing,
  type ReputationSummary,
} from '@scruple-marketplace/shared';
import {
  DEFAULT_BROWSE_FILTERS,
  FilterSidebar,
  type BrowseFilterState,
} from '../components/FilterSidebar';
import { EmptyState } from '../components/EmptyState';
import { ListingCard } from '../components/ListingCard';
import { formatCount } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { browsePath, sellPath, useRoute } from '../lib/routes';
import {
  buildWebsiteJsonLd,
  DEFAULT_DESCRIPTION,
  DEFAULT_TITLE,
  SITE_NAME,
  usePageSeo,
} from '../lib/seo';
import { useMarketplace } from '../state/MarketplaceContext';
import { useHydrateProfiles } from '../state/useProfile';

const SORT_LABELS: ReadonlyArray<{ value: ListingSortOption; label: string }> = [
  { value: 'newest', label: 'Newest First' },
  { value: 'price_asc', label: 'Price: Low → High' },
  { value: 'price_desc', label: 'Price: High → Low' },
  { value: 'top_rated', label: 'Top Rated' },
  { value: 'most_reviewed', label: 'Most Reviewed' },
];

const TYPE_SEO_TITLE: Record<'physical' | 'digital' | 'service', string> = {
  physical: `Physical Goods — ${SITE_NAME}`,
  digital: `Digital Products — ${SITE_NAME}`,
  service: `Fixed Services — ${SITE_NAME}`,
};

const TYPE_SEO_DESCRIPTION: Record<'physical' | 'digital' | 'service', string> = {
  physical:
    'Shop physical goods paid directly with Scruple eCash or on-chain XSL. Encrypted shipping checkout and verified buyer reviews.',
  digital:
    'Browse digital products and downloads paid directly with Scruple eCash or on-chain XSL.',
  service:
    'Hire fixed-price services paid directly with Scruple eCash or on-chain XSL. Clear deliverables, direct payments, and verified reviews.',
};

export const BrowsePage: React.FC<{
  onNavigate: (path: string, options?: { replace?: boolean; scroll?: boolean }) => void;
}> = ({ onNavigate }) => {
  const { route } = useRoute();
  const {
    listings,
    stalls,
    publicLoaded,
    relayState,
    reconnectRelay,
    searchListingsRemote,
    getProfile,
    getListingReputation,
    getMerchantReputation,
  } = useMarketplace();

  const [queryText, setQueryText] = useState(() =>
    route.name === 'browse' && route.query ? route.query : '',
  );
  const [filters, setFilters] = useState<BrowseFilterState>(() => ({
    ...DEFAULT_BROWSE_FILTERS,
    listingType:
      route.name === 'browse' && isListingType(route.type) ? route.type : 'all',
    category:
      route.name === 'browse' && isValidCategorySlug(route.category)
        ? route.category
        : 'all',
    tag: route.name === 'browse' && route.tag ? route.tag : null,
  }));
  const [sort, setSort] = useState<ListingSortOption>('newest');
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteMatches, setRemoteMatches] = useState<MarketplaceListing[]>([]);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  const lastUrlSyncRef = useRef(
    route.name === 'browse'
      ? browsePath({
          query: route.query,
          category: route.category,
          type: route.type,
          tag: route.tag,
        })
      : '/',
  );

  // Sync URL query params -> local state when navigated externally (back/forward, links, header Home)
  useEffect(() => {
    if (route.name !== 'browse') return;
    const incomingUrl = browsePath({
      query: route.query,
      category: route.category,
      type: route.type,
      tag: route.tag,
    });
    if (incomingUrl === lastUrlSyncRef.current) return;
    lastUrlSyncRef.current = incomingUrl;

    setQueryText(route.query ?? '');
    setFilters((prev) => ({
      ...prev,
      listingType: isListingType(route.type) ? route.type : 'all',
      category: isValidCategorySlug(route.category) ? route.category : 'all',
      tag: route.tag ?? null,
    }));
  }, [route]);

  // Sync local filter/search state -> URL search params bidirectionally (?q=, ?category=, ?type=, ?tag=)
  useEffect(() => {
    if (route.name !== 'browse') return;
    const targetUrl = browsePath({
      query: queryText.trim() || undefined,
      category: filters.category,
      type: filters.listingType,
      tag: filters.tag,
    });
    if (targetUrl === lastUrlSyncRef.current) return;

    const currentQuery = route.query ?? '';
    const onlyQueryChanged =
      queryText.trim() !== currentQuery.trim() &&
      (isValidCategorySlug(route.category) ? route.category : 'all') === filters.category &&
      (isListingType(route.type) ? route.type : 'all') === filters.listingType &&
      (route.tag ?? null) === filters.tag;

    if (onlyQueryChanged) {
      const timer = window.setTimeout(() => {
        lastUrlSyncRef.current = targetUrl;
        onNavigate(targetUrl, { replace: true, scroll: false });
      }, 180);
      return () => window.clearTimeout(timer);
    }

    lastUrlSyncRef.current = targetUrl;
    onNavigate(targetUrl, { replace: true, scroll: false });
  }, [route, queryText, filters.category, filters.listingType, filters.tag, onNavigate]);

  // Escape & body scroll lock for mobile filter drawer
  useEffect(() => {
    if (!mobileFilterOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileFilterOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [mobileFilterOpen]);

  // Dynamic SEO metadata + WebSite SearchAction JSON-LD
  const seoMeta = useMemo(() => {
    const trimmedQ = queryText.trim();
    const activeCat = filters.category !== 'all' ? getCategoryBySlug(filters.category) : null;
    const canonicalPath = browsePath({
      query: trimmedQ || undefined,
      category: filters.category,
      type: filters.listingType,
      tag: filters.tag,
    });

    if (trimmedQ) {
      return {
        title: `"${trimmedQ}" — Search Results | ${SITE_NAME}`,
        description: `Search results for "${trimmedQ}" on ${SITE_NAME}. Buy physical goods, digital products, and fixed-price services directly with Scruple eCash or on-chain XSL.`,
        canonicalPath,
      };
    }

    if (activeCat) {
      return {
        title: `${activeCat.name} — ${SITE_NAME}`,
        description: `${activeCat.description} Buy and sell directly with Scruple on ${SITE_NAME}.`,
        canonicalPath,
      };
    }

    if (filters.listingType !== 'all') {
      return {
        title: TYPE_SEO_TITLE[filters.listingType],
        description: TYPE_SEO_DESCRIPTION[filters.listingType],
        canonicalPath,
      };
    }

    if (filters.tag) {
      return {
        title: `#${filters.tag} — ${SITE_NAME}`,
        description: `Browse #${filters.tag} listings on ${SITE_NAME}. Buy and sell goods and services directly with Scruple.`,
        canonicalPath,
      };
    }

    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      canonicalPath: '/',
    };
  }, [queryText, filters.category, filters.listingType, filters.tag]);

  const websiteJsonLd = useMemo(() => buildWebsiteJsonLd(), []);

  usePageSeo({
    title: seoMeta.title,
    description: seoMeta.description,
    canonicalPath: seoMeta.canonicalPath,
    robots: 'index, follow',
    ogType: 'website',
    jsonLd: websiteJsonLd,
  });

  const goLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  // Debounced remote search when query >= 2 chars
  useEffect(() => {
    const trimmed = queryText.trim();
    if (trimmed.length < 2) {
      setRemoteMatches([]);
      setRemoteSearching(false);
      return;
    }

    let cancelled = false;
    setRemoteSearching(true);
    const timer = window.setTimeout(() => {
      void searchListingsRemote(trimmed)
        .then((found) => {
          if (!cancelled) setRemoteMatches(found);
        })
        .catch(() => {
          if (!cancelled) setRemoteMatches([]);
        })
        .finally(() => {
          if (!cancelled) setRemoteSearching(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [queryText, searchListingsRemote]);

  // Merge live listings with any extra remote search hits
  const combinedListings = useMemo(() => {
    if (remoteMatches.length === 0) return listings;
    const byAddr = new Map<string, MarketplaceListing>();
    for (const item of listings) {
      byAddr.set(item.addressTag, item);
    }
    for (const item of remoteMatches) {
      if (!byAddr.has(item.addressTag)) {
        byAddr.set(item.addressTag, item);
      }
    }
    return Array.from(byAddr.values());
  }, [listings, remoteMatches]);

  // Hydrate merchant profiles for search & card display
  const merchantPubkeys = useMemo(
    () => Array.from(new Set(combinedListings.map((l) => l.pubkey))),
    [combinedListings],
  );
  useHydrateProfiles(merchantPubkeys);

  // Active catalog listings for category & sidebar counts
  const activeListings = useMemo(
    () => combinedListings.filter((l) => l.status === 'active'),
    [combinedListings],
  );

  // Live category counts across active listings
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of activeListings) {
      counts.set(l.category, (counts.get(l.category) ?? 0) + 1);
    }
    return counts;
  }, [activeListings]);

  // Populated categories for mobile quick-pill swipe bar
  const populatedCategories = useMemo(() => {
    const items: Array<{ slug: string; name: string; count: number }> = [];
    for (const [slug, count] of categoryCounts.entries()) {
      if (count <= 0) continue;
      const cat = getCategoryBySlug(slug);
      if (cat) items.push({ slug: cat.slug, name: cat.name, count });
    }
    return items.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.name.localeCompare(b.name)));
  }, [categoryCounts]);

  // Popular tags for desktop quick discovery chips
  const popularTags = useMemo(() => {
    const freq = new Map<string, number>();
    for (const l of activeListings) {
      for (const t of l.tags) {
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));
  }, [activeListings]);

  // Build search context (merchant names + listing/merchant reputations)
  const searchContext = useMemo(() => {
    const merchantNames = new Map<string, string>();
    const merchantReputations = new Map<string, ReputationSummary>();
    const listingReputations = new Map<string, ReputationSummary>();

    const stallByPubkey = new Map<string, string>();
    for (const s of stalls) {
      if (!stallByPubkey.has(s.pubkey)) stallByPubkey.set(s.pubkey, s.name);
    }

    for (const pk of merchantPubkeys) {
      const profile = getProfile(pk);
      const stallName = stallByPubkey.get(pk);
      const displayName = getDisplayName(pk, profile);
      merchantNames.set(pk, stallName ? `${stallName} ${displayName}` : displayName);
      merchantReputations.set(pk, getMerchantReputation(pk));
    }

    for (const l of combinedListings) {
      listingReputations.set(l.addressTag, getListingReputation(l.addressTag));
    }

    return { merchantNames, merchantReputations, listingReputations };
  }, [
    stalls,
    merchantPubkeys,
    combinedListings,
    getProfile,
    getMerchantReputation,
    getListingReputation,
  ]);

  const minGrains = useMemo(() => {
    const raw = filters.minXsl.trim();
    return raw ? parseXslToSafeGrains(raw) : null;
  }, [filters.minXsl]);

  const maxGrains = useMemo(() => {
    const raw = filters.maxXsl.trim();
    return raw ? parseXslToSafeGrains(raw) : null;
  }, [filters.maxXsl]);

  const filteredListings = useMemo(
    () =>
      filterAndSortListings(
        combinedListings,
        {
          query: queryText,
          listingType: filters.listingType,
          category: filters.category,
          rail: filters.rail,
          minGrains,
          maxGrains,
          minRating: filters.minRating,
          inStockOnly: filters.inStockOnly,
          tag: filters.tag,
          sort,
        },
        searchContext,
      ),
    [combinedListings, queryText, filters, minGrains, maxGrains, sort, searchContext],
  );

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.listingType !== 'all') count += 1;
    if (filters.category !== 'all') count += 1;
    if (filters.rail !== 'all') count += 1;
    if (filters.minXsl.trim() || filters.maxXsl.trim()) count += 1;
    if (filters.minRating !== null) count += 1;
    if (filters.inStockOnly) count += 1;
    if (filters.tag !== null) count += 1;
    return count;
  }, [filters]);

  const hasActiveFilters = queryText.trim().length > 0 || activeFilterCount > 0;

  const resetAllFilters = () => {
    setQueryText('');
    setFilters(DEFAULT_BROWSE_FILTERS);
    setSort('newest');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = queryText.trim();
    const targetUrl = browsePath({
      query: trimmed || undefined,
      category: filters.category,
      type: filters.listingType,
      tag: filters.tag,
    });
    if (targetUrl !== lastUrlSyncRef.current) {
      lastUrlSyncRef.current = targetUrl;
      onNavigate(targetUrl, { replace: true, scroll: false });
    }
    if (trimmed.length >= 2) {
      setRemoteSearching(true);
      void searchListingsRemote(trimmed)
        .then((found) => setRemoteMatches(found))
        .catch(() => {})
        .finally(() => setRemoteSearching(false));
    }
  };

  const isRelayOffline =
    relayState.state === 'disconnected' || relayState.state === 'error';

  return (
    <>
      {/* Focused Search & List-an-Item Action Strip */}
      <section className="mkt-hero">
        <div className="container">
          <h1 className="sr-only">
            Scruple Marketplace — Buy &amp; Sell Goods and Services with Scruple
          </h1>

          <div className="mkt-search-cta-row">
            <form className="mkt-hero-search" onSubmit={handleSearchSubmit} role="search">
              <label htmlFor="catalog-search-input" className="sr-only">
                Search Scruple Marketplace listings
              </label>
              <div className="mkt-search-box">
                <svg
                  className="mkt-search-icon"
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="square"
                  strokeLinejoin="miter"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <line x1="20" y1="20" x2="16.2" y2="16.2" />
                </svg>
                <input
                  id="catalog-search-input"
                  type="search"
                  className="mkt-search-input"
                  placeholder="Search physical goods, digital products, services, tags, or sellers…"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                />
                {queryText.trim() && (
                  <button
                    type="button"
                    className="mkt-search-clear-btn"
                    aria-label="Clear search"
                    onClick={() => setQueryText('')}
                  >
                    ×
                  </button>
                )}
                <button type="submit" className="btn mkt-search-submit">
                  {remoteSearching ? '…' : 'SEARCH'}
                </button>
              </div>
            </form>

            <div className="mkt-hero-actions">
              {isRelayOffline && (
                <button
                  type="button"
                  className="btn btn-sm btn-rust-outline"
                  onClick={reconnectRelay}
                >
                  OFFLINE · RECONNECT
                </button>
              )}
              <a
                href={sellPath()}
                className="btn mkt-sell-cta"
                onClick={(e) => goLink(e, sellPath())}
              >
                + LIST AN ITEM →
              </a>
            </div>
          </div>

          {/* Mobile Horizontal Swipeable Quick-Pills (<= 900px) */}
          <nav className="mkt-mobile-pills" aria-label="Quick categories">
            <a
              href={browsePath({ query: queryText.trim() || undefined })}
              className={`filter-pill${
                filters.listingType === 'all' && filters.category === 'all' ? ' active' : ''
              }`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                setFilters({ ...filters, listingType: 'all', category: 'all' });
              }}
            >
              All
            </a>
            {(
              [
                { value: 'physical', label: 'Physical' },
                { value: 'digital', label: 'Digital' },
                { value: 'service', label: 'Services' },
              ] as const
            ).map((t) => {
              const active = filters.listingType === t.value && filters.category === 'all';
              return (
                <a
                  key={t.value}
                  href={browsePath({
                    query: queryText.trim() || undefined,
                    type: t.value,
                  })}
                  className={`filter-pill${active ? ' active' : ''}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    setFilters({
                      ...filters,
                      listingType: active ? 'all' : t.value,
                      category: 'all',
                    });
                  }}
                >
                  {t.label}
                </a>
              );
            })}
            {populatedCategories.map((cat) => {
              const active = filters.category === cat.slug;
              return (
                <a
                  key={cat.slug}
                  href={browsePath({
                    query: queryText.trim() || undefined,
                    category: active ? undefined : cat.slug,
                  })}
                  className={`filter-pill${active ? ' active' : ''}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    setFilters({
                      ...filters,
                      listingType: 'all',
                      category: active ? 'all' : cat.slug,
                    });
                  }}
                >
                  {cat.name}
                </a>
              );
            })}
          </nav>
        </div>
      </section>

      {/* Catalog Layout */}
      <section className="page-section mkt-browse-section">
        <div className="container">
          <h2 className="sr-only">Marketplace Catalog</h2>
          <div className="mkt-catalog-layout">
            {/* Desktop Sidebar (hidden <= 900px; mobile uses slide-over drawer) */}
            <div className="mkt-desktop-sidebar">
              <FilterSidebar
                filters={filters}
                onChange={setFilters}
                onReset={resetAllFilters}
                categoryCounts={categoryCounts}
                totalActiveCount={activeListings.length}
                hasActiveFilters={hasActiveFilters}
              />

              <div className="mkt-sidebar-sell-card">
                <div className="mono-micro" style={{ color: 'var(--rust)' }}>
                  SELL FOR SCRUPLE
                </div>
                <div className="mkt-sidebar-sell-title">Have something to sell?</div>
                <p className="mkt-sidebar-sell-copy">
                  List physical goods, digital products, or fixed-price services and get paid
                  directly in {SCRUPLE_SYMBOL} Scruple.
                </p>
                <a
                  href={sellPath()}
                  className="btn btn-sm mkt-sell-cta"
                  style={{ width: '100%' }}
                  onClick={(e) => goLink(e, sellPath())}
                >
                  LIST AN ITEM OR SERVICE →
                </a>
              </div>
            </div>

            <div style={{ minWidth: 0 }}>
              {/* Mobile Compact Filter & Sort Bar (<= 900px) */}
              <div className="mkt-mobile-bar">
                <div className="mkt-mobile-bar-left">
                  <button
                    type="button"
                    className={`btn btn-xs ${activeFilterCount > 0 ? '' : 'btn-subtle'}`}
                    data-testid="mobile-filters-btn"
                    onClick={() => setMobileFilterOpen(true)}
                  >
                    FILTERS{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
                  </button>
                  <span className="mkt-results-meta">
                    {formatCount(filteredListings.length)}{' '}
                    {filteredListings.length === 1 ? 'ITEM' : 'ITEMS'}
                  </span>
                </div>

                <label htmlFor="mobile-sort-select" className="sr-only">
                  Sort listings
                </label>
                <select
                  id="mobile-sort-select"
                  className="select"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as ListingSortOption)}
                >
                  {SORT_LABELS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Desktop Toolbar: Result count, active filter chips, sort */}
              <div className="mkt-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="mkt-results-meta">
                    {formatCount(filteredListings.length)}{' '}
                    {filteredListings.length === 1 ? 'LISTING' : 'LISTINGS'}
                    {remoteSearching ? ' · SEARCHING…' : ''}
                  </span>

                  {/* Active Filter Chips */}
                  {queryText.trim() && (
                    <button
                      type="button"
                      className="badge badge-rust"
                      onClick={() => setQueryText('')}
                      title="Remove search query"
                    >
                      QUERY: “{queryText.trim()}” ×
                    </button>
                  )}
                  {filters.listingType !== 'all' && (
                    <button
                      type="button"
                      className="badge badge-neutral"
                      onClick={() => setFilters({ ...filters, listingType: 'all' })}
                    >
                      TYPE: {filters.listingType.toUpperCase()} ×
                    </button>
                  )}
                  {filters.category !== 'all' && (
                    <button
                      type="button"
                      className="badge badge-neutral"
                      onClick={() => setFilters({ ...filters, category: 'all' })}
                    >
                      {getCategoryBySlug(filters.category)?.name ?? filters.category} ×
                    </button>
                  )}
                  {filters.rail !== 'all' && (
                    <button
                      type="button"
                      className="badge badge-neutral"
                      onClick={() => setFilters({ ...filters, rail: 'all' })}
                    >
                      {filters.rail === 'xsl-l1' ? 'ON-CHAIN XSL' : 'SCRUPLE ECASH'} ×
                    </button>
                  )}
                  {(filters.minXsl.trim() || filters.maxXsl.trim()) && (
                    <button
                      type="button"
                      className="badge badge-neutral"
                      onClick={() => setFilters({ ...filters, minXsl: '', maxXsl: '' })}
                    >
                      PRICE: {filters.minXsl.trim() || '0'}–{filters.maxXsl.trim() || '∞'}{' '}
                      {SCRUPLE_SYMBOL} ×
                    </button>
                  )}
                  {filters.minRating !== null && (
                    <button
                      type="button"
                      className="badge badge-gold"
                      onClick={() => setFilters({ ...filters, minRating: null })}
                    >
                      {filters.minRating}★+ ×
                    </button>
                  )}
                  {filters.inStockOnly && (
                    <button
                      type="button"
                      className="badge badge-olive"
                      onClick={() => setFilters({ ...filters, inStockOnly: false })}
                    >
                      IN STOCK ONLY ×
                    </button>
                  )}
                  {filters.tag && (
                    <button
                      type="button"
                      className="badge badge-rust"
                      onClick={() => setFilters({ ...filters, tag: null })}
                    >
                      #{filters.tag} ×
                    </button>
                  )}
                </div>

                <div className="mkt-sort-wrap">
                  <label htmlFor="catalog-sort-select" className="mono-micro muted">
                    SORT
                  </label>
                  <select
                    id="catalog-sort-select"
                    className="select"
                    value={sort}
                    onChange={(e) => setSort(e.target.value as ListingSortOption)}
                  >
                    {SORT_LABELS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Popular Tags Quick Discovery Bar (Desktop > 900px) */}
              {popularTags.length > 0 && (
                <div className="mkt-desktop-tags">
                  <span className="mono-micro muted" style={{ marginRight: '0.2rem' }}>
                    TAGS:
                  </span>
                  {popularTags.map(({ tag }) => {
                    const active = filters.tag === tag;
                    const tagHref = browsePath({
                      query: queryText.trim() || undefined,
                      category: filters.category,
                      type: filters.listingType,
                      tag: active ? null : tag,
                    });
                    return (
                      <a
                        key={tag}
                        href={tagHref}
                        className={`filter-pill${active ? ' active' : ''}`}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
                            return;
                          e.preventDefault();
                          setFilters({ ...filters, tag: active ? null : tag });
                        }}
                      >
                        #{tag}
                      </a>
                    );
                  })}
                </div>
              )}

              {/* Loading Skeleton / Empty State / Listing Grid */}
              {!publicLoaded && combinedListings.length === 0 ? (
                <div className="listing-grid" aria-busy="true" aria-label="Loading catalog">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div key={idx} className="listing-card" style={{ opacity: 0.65 }}>
                      <div className="listing-card-media">
                        <div className="listing-card-placeholder">
                          <span className="mono-micro muted">LOADING…</span>
                        </div>
                      </div>
                      <div className="listing-card-body">
                        <div
                          style={{
                            height: '12px',
                            width: '45%',
                            background: 'var(--paper-lo)',
                          }}
                        />
                        <div
                          style={{
                            height: '22px',
                            width: '85%',
                            background: 'var(--paper-lo)',
                            marginTop: '0.35rem',
                          }}
                        />
                        <div
                          style={{
                            height: '14px',
                            width: '70%',
                            background: 'var(--paper-lo)',
                            marginTop: '0.35rem',
                          }}
                        />
                      </div>
                      <div className="listing-card-footer">
                        <span className="mono-micro muted">— {SCRUPLE_SYMBOL}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredListings.length === 0 ? (
                <EmptyState
                  eyebrow={hasActiveFilters ? 'NO MATCHING LISTINGS' : 'CATALOG EMPTY'}
                  title={
                    hasActiveFilters
                      ? 'No listings match these filters'
                      : 'No listings published yet'
                  }
                  description={
                    hasActiveFilters
                      ? 'Try broadening your search terms, clearing price bounds, or resetting category filters.'
                      : 'Be the first seller on Scruple Marketplace — list a physical item, digital download, or fixed-price service.'
                  }
                  actionLabel={
                    hasActiveFilters ? 'RESET ALL FILTERS' : 'LIST AN ITEM OR SERVICE →'
                  }
                  onAction={
                    hasActiveFilters ? resetAllFilters : () => onNavigate(sellPath())
                  }
                />
              ) : (
                <>
                  <div className="listing-grid">
                    {filteredListings.map((listing) => (
                      <ListingCard
                        key={listing.addressTag}
                        listing={listing}
                        onNavigate={onNavigate}
                      />
                    ))}
                  </div>

                  <div className="mkt-bottom-sell-banner">
                    <div>
                      <div className="mono-micro" style={{ color: 'var(--rust)' }}>
                        SELL ON SCRUPLE MARKETPLACE
                      </div>
                      <div className="mkt-bottom-sell-text">
                        List physical goods, digital products, or fixed-price services and get paid
                        directly in {SCRUPLE_SYMBOL} Scruple.
                      </div>
                    </div>
                    <a
                      href={sellPath()}
                      className="btn btn-sm mkt-sell-cta"
                      onClick={(e) => goLink(e, sellPath())}
                    >
                      + LIST AN ITEM →
                    </a>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Mobile Slide-Over Filter Drawer */}
      {mobileFilterOpen && (
        <div
          className="filter-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Filter catalog"
          onClick={() => setMobileFilterOpen(false)}
        >
          <div className="filter-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="filter-drawer-head">
              <span className="mono-label" style={{ color: 'var(--ink)' }}>
                FILTERS{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {hasActiveFilters && (
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={resetAllFilters}
                  >
                    CLEAR
                  </button>
                )}
                <button
                  type="button"
                  className="modal-close"
                  aria-label="Close filters"
                  onClick={() => setMobileFilterOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>

            <div className="filter-drawer-body">
              <FilterSidebar
                filters={filters}
                onChange={setFilters}
                onReset={resetAllFilters}
                categoryCounts={categoryCounts}
                totalActiveCount={activeListings.length}
                hasActiveFilters={hasActiveFilters}
                inDrawer
              />
            </div>

            <div className="filter-drawer-footer">
              <button
                type="button"
                className="btn"
                style={{ width: '100%' }}
                onClick={() => setMobileFilterOpen(false)}
              >
                SHOW {formatCount(filteredListings.length)}{' '}
                {filteredListings.length === 1 ? 'RESULT' : 'RESULTS'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
