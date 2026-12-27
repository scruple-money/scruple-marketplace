import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  filterAndSortListings,
  getCategoryBySlug,
  isListingType,
  isScrupleRail,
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
import { sellPath, useRoute } from '../lib/routes';
import { useMarketplace } from '../state/MarketplaceContext';
import { useHydrateProfiles } from '../state/useProfile';

const SORT_LABELS: ReadonlyArray<{ value: ListingSortOption; label: string }> = [
  { value: 'newest', label: 'Newest First' },
  { value: 'price_asc', label: 'Price: Low → High' },
  { value: 'price_desc', label: 'Price: High → Low' },
  { value: 'top_rated', label: 'Top Rated' },
  { value: 'most_reviewed', label: 'Most Reviewed' },
];

export const BrowsePage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const { route } = useRoute();
  const {
    listings,
    stalls,
    verifiedOrders,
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
    rail: route.name === 'browse' && isScrupleRail(route.rail) ? route.rail : 'all',
  }));
  const [sort, setSort] = useState<ListingSortOption>('newest');
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteMatches, setRemoteMatches] = useState<MarketplaceListing[]>([]);

  const lastUrlSyncRef = useRef('');

  // Sync URL query params when navigated externally (e.g. clicking category breadcrumb)
  useEffect(() => {
    if (route.name !== 'browse') return;
    const key = `${route.query ?? ''}|${route.category ?? ''}|${route.type ?? ''}|${route.rail ?? ''}`;
    if (key === lastUrlSyncRef.current) return;
    lastUrlSyncRef.current = key;

    if (route.query !== undefined) {
      setQueryText(route.query);
    }
    if (route.category !== undefined || route.type !== undefined || route.rail !== undefined) {
      setFilters((prev) => ({
        ...prev,
        listingType: isListingType(route.type) ? route.type : prev.listingType,
        category: isValidCategorySlug(route.category) ? route.category : prev.category,
        rail: isScrupleRail(route.rail) ? route.rail : prev.rail,
      }));
    }
  }, [route]);

  // Debounced NIP-50 relay search when query >= 2 chars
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

  // Merge live relay listings with any extra NIP-50 remote hits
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

  // Active catalog stats for masthead ledger strip
  const activeListings = useMemo(
    () => combinedListings.filter((l) => l.status === 'active'),
    [combinedListings],
  );

  const ledgerStats = useMemo(() => {
    const merchantSet = new Set<string>();
    let physicalCount = 0;
    let digitalServiceCount = 0;

    for (const stall of stalls) {
      merchantSet.add(stall.pubkey);
    }
    for (const l of activeListings) {
      merchantSet.add(l.pubkey);
      if (l.listingType === 'physical') physicalCount += 1;
      else digitalServiceCount += 1;
    }

    return {
      activeCount: activeListings.length,
      merchantCount: merchantSet.size,
      physicalCount,
      digitalServiceCount,
      verifiedOrdersCount: verifiedOrders.size,
    };
  }, [activeListings, stalls, verifiedOrders]);

  // Live category counts across active listings
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of activeListings) {
      counts.set(l.category, (counts.get(l.category) ?? 0) + 1);
    }
    return counts;
  }, [activeListings]);

  // Popular tags for quick discovery chips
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

  const hasActiveFilters =
    queryText.trim().length > 0 ||
    filters.listingType !== 'all' ||
    filters.category !== 'all' ||
    filters.rail !== 'all' ||
    filters.minXsl.trim().length > 0 ||
    filters.maxXsl.trim().length > 0 ||
    filters.minRating !== null ||
    filters.inStockOnly ||
    filters.tag !== null;

  const resetAllFilters = () => {
    setQueryText('');
    setFilters(DEFAULT_BROWSE_FILTERS);
    setSort('newest');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = queryText.trim();
    if (trimmed.length >= 2) {
      setRemoteSearching(true);
      void searchListingsRemote(trimmed)
        .then((found) => setRemoteMatches(found))
        .catch(() => {})
        .finally(() => setRemoteSearching(false));
    }
  };

  return (
    <>
      {/* Archival Masthead */}
      <section className="mkt-hero hero-grid-bg">
        <div className="container">
          <div className="mkt-hero-head">
            <div>
              <div className="eyebrow">
                SCRUPLE MARKETPLACE · NON-CUSTODIAL NOSTR COMMERCE
              </div>
              <h1 className="mkt-hero-title">
                Direct commerce in <em>Scruple.</em>
              </h1>
              <p className="mkt-hero-lede">
                Browse physical goods, digital downloads, and fixed-scope services settled directly
                in {SCRUPLE_SYMBOL} XSL Layer 1 or SIP-0002 eCash. Encrypted NIP-59 orders, zero
                escrow fees, and verifiable merchant reputation.
              </p>
            </div>

            <div className="mkt-hero-actions">
              {relayState.state === 'connected' || relayState.state === 'authenticated' ? (
                <span className="badge badge-olive" title={relayState.relayUrl}>
                  <span className="status-dot status-dot-olive" aria-hidden="true" />
                  {relayState.state === 'authenticated' ? 'RELAY AUTHENTICATED' : 'RELAY CONNECTED'}
                </span>
              ) : relayState.state === 'connecting' || relayState.state === 'authenticating' ? (
                <span className="badge badge-gold">
                  <span className="status-dot status-dot-gold status-dot-pulse" aria-hidden="true" />
                  SYNCING RELAY…
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-xs btn-rust-outline"
                  onClick={reconnectRelay}
                >
                  RELAY OFFLINE · RECONNECT
                </button>
              )}

              <button
                type="button"
                className="btn"
                onClick={() => onNavigate(sellPath())}
              >
                LIST AN ITEM OR SERVICE →
              </button>
            </div>
          </div>

          {/* Instant + NIP-50 Search Bar */}
          <form className="mkt-hero-search" onSubmit={handleSearchSubmit} role="search">
            <label htmlFor="catalog-search-input" className="skip">
              Search Scruple Marketplace listings
            </label>
            <input
              id="catalog-search-input"
              type="search"
              className="input"
              placeholder="Search physical goods, code audits, website builds, hardware, tags, or merchants…"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
            />
            {queryText.trim() && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setQueryText('')}
              >
                CLEAR
              </button>
            )}
            <button type="submit" className="btn btn-sm">
              {remoteSearching ? 'SEARCHING…' : 'SEARCH'}
            </button>
          </form>

          {/* 4-Column Market Ledger Strip */}
          <div className="mkt-ledger-strip" aria-label="Marketplace live statistics">
            <div className="mkt-ledger-cell">
              <span className="mkt-ledger-label">ACTIVE LISTINGS</span>
              <span className="mkt-ledger-val">{formatCount(ledgerStats.activeCount)}</span>
              <span className="mkt-ledger-sub">OPEN P2P CATALOG</span>
            </div>
            <div className="mkt-ledger-cell">
              <span className="mkt-ledger-label">MERCHANTS</span>
              <span className="mkt-ledger-val">{formatCount(ledgerStats.merchantCount)}</span>
              <span className="mkt-ledger-sub">SELF-CUSTODIAL STALLS</span>
            </div>
            <div className="mkt-ledger-cell">
              <span className="mkt-ledger-label">PHYSICAL / DIGITAL &amp; SERVICES</span>
              <span className="mkt-ledger-val">
                {formatCount(ledgerStats.physicalCount)} /{' '}
                {formatCount(ledgerStats.digitalServiceCount)}
              </span>
              <span className="mkt-ledger-sub">GOODS · FIXED SERVICES</span>
            </div>
            <div className="mkt-ledger-cell">
              <span className="mkt-ledger-label">VERIFIED ORDERS</span>
              <span className="mkt-ledger-val">
                {formatCount(ledgerStats.verifiedOrdersCount)}
              </span>
              <span className="mkt-ledger-sub">MUTUAL KIND 30403 PROOFS</span>
            </div>
          </div>
        </div>
      </section>

      {/* Catalog Two-Column Layout */}
      <section className="page-section">
        <div className="container">
          <div className="mkt-catalog-layout">
            <FilterSidebar
              filters={filters}
              onChange={setFilters}
              onReset={resetAllFilters}
              categoryCounts={categoryCounts}
              totalActiveCount={ledgerStats.activeCount}
              hasActiveFilters={hasActiveFilters}
            />

            <div style={{ minWidth: 0 }}>
              {/* Toolbar: Result count, active filter chips, sort */}
              <div className="mkt-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="mkt-results-meta">
                    {formatCount(filteredListings.length)}{' '}
                    {filteredListings.length === 1 ? 'LISTING' : 'LISTINGS'}
                    {remoteSearching ? ' · QUERYING NIP-50…' : ''}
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
                      className="badge badge-olive"
                      onClick={() => setFilters({ ...filters, rail: 'all' })}
                    >
                      RAIL: {filters.rail === 'xsl-l1' ? 'L1 XSL' : 'SIP-0002 ECASH'} ×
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

              {/* Popular Tags Quick Discovery Bar */}
              {popularTags.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    flexWrap: 'wrap',
                    marginBottom: '1rem',
                  }}
                >
                  <span className="mono-micro muted" style={{ marginRight: '0.2rem' }}>
                    TAGS:
                  </span>
                  {popularTags.map(({ tag }) => {
                    const active = filters.tag === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`filter-pill${active ? ' active' : ''}`}
                        onClick={() =>
                          setFilters({ ...filters, tag: active ? null : tag })
                        }
                      >
                        #{tag}
                      </button>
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
                          <span className="mono-micro muted">SYNCING RELAY…</span>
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
                      : 'Be the first merchant on the Scruple Marketplace — publish a physical item, digital download, or fixed-scope service.'
                  }
                  actionLabel={
                    hasActiveFilters ? 'RESET ALL FILTERS' : 'LIST AN ITEM OR SERVICE →'
                  }
                  onAction={
                    hasActiveFilters ? resetAllFilters : () => onNavigate(sellPath())
                  }
                />
              ) : (
                <div className="listing-grid">
                  {filteredListings.map((listing) => (
                    <ListingCard
                      key={listing.addressTag}
                      listing={listing}
                      onNavigate={onNavigate}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
};
