import React, { useMemo, useState } from 'react';
import {
  getCategoriesByGroup,
  getCategoryBySlug,
  parseXslToSafeGrains,
  SCRUPLE_SYMBOL,
  type ListingType,
  type MarketplaceCategory,
  type ScrupleRail,
} from '@scruple-marketplace/shared';
import { browsePath } from '../lib/routes';

export interface BrowseFilterState {
  listingType: ListingType | 'all';
  category: string | 'all';
  rail: ScrupleRail | 'all';
  minXsl: string;
  maxXsl: string;
  minRating: number | null;
  inStockOnly: boolean;
  tag: string | null;
}

export const DEFAULT_BROWSE_FILTERS: BrowseFilterState = {
  listingType: 'all',
  category: 'all',
  rail: 'all',
  minXsl: '',
  maxXsl: '',
  minRating: null,
  inStockOnly: false,
  tag: null,
};

export interface FilterSidebarProps {
  filters: BrowseFilterState;
  onChange: (next: BrowseFilterState) => void;
  onReset: () => void;
  categoryCounts: ReadonlyMap<string, number>;
  totalActiveCount: number;
  hasActiveFilters: boolean;
  /** Render flat inside the mobile slide-over drawer instead of sticky desktop sidebar chrome. */
  inDrawer?: boolean;
}

const PHYSICAL_CATEGORIES = getCategoriesByGroup('physical');
const DIGITAL_SERVICE_CATEGORIES = getCategoriesByGroup('digital-service');
const COLLAPSED_GROUP_LIMIT = 6;

const TYPE_OPTIONS: ReadonlyArray<{ value: ListingType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'physical', label: 'Physical Goods' },
  { value: 'digital', label: 'Digital Products' },
  { value: 'service', label: 'Fixed Services' },
];

const RATING_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: 'Any' },
  { value: 4, label: '4★+' },
  { value: 4.5, label: '4.5★+' },
];

const RAIL_OPTIONS: ReadonlyArray<{ value: ScrupleRail | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'xsl-ecash', label: 'Scruple eCash' },
  { value: 'xsl-l1', label: 'On-Chain XSL' },
];

function selectVisibleCategories(
  categories: readonly MarketplaceCategory[],
  counts: ReadonlyMap<string, number>,
  selectedSlug: string,
  searchTerm: string,
  expanded: boolean,
): { visible: readonly MarketplaceCategory[]; hiddenCount: number } {
  const q = searchTerm.trim().toLowerCase();
  if (q) {
    const matched = categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q),
    );
    return { visible: matched, hiddenCount: 0 };
  }

  if (expanded || categories.length <= COLLAPSED_GROUP_LIMIT) {
    return { visible: categories, hiddenCount: 0 };
  }

  // Prioritize active selection & populated categories while preserving canonical order within tiers
  const prioritized = [...categories].sort((a, b) => {
    const aSelected = a.slug === selectedSlug ? 1 : 0;
    const bSelected = b.slug === selectedSlug ? 1 : 0;
    if (bSelected !== aSelected) return bSelected - aSelected;
    const aCount = counts.get(a.slug) ?? 0;
    const bCount = counts.get(b.slug) ?? 0;
    if ((bCount > 0 ? 1 : 0) !== (aCount > 0 ? 1 : 0)) return bCount > 0 ? 1 : -1;
    if (bCount !== aCount) return bCount - aCount;
    return 0;
  });

  const visible = prioritized.slice(0, COLLAPSED_GROUP_LIMIT);
  return { visible, hiddenCount: Math.max(0, categories.length - visible.length) };
}

export const FilterSidebar: React.FC<FilterSidebarProps> = ({
  filters,
  onChange,
  onReset,
  categoryCounts,
  totalActiveCount,
  hasActiveFilters,
  inDrawer = false,
}) => {
  const [catQuery, setCatQuery] = useState('');
  const [physicalExpanded, setPhysicalExpanded] = useState(false);
  const [digitalExpanded, setDigitalExpanded] = useState(false);

  const minInvalid =
    filters.minXsl.trim().length > 0 && parseXslToSafeGrains(filters.minXsl) === null;
  const maxInvalid =
    filters.maxXsl.trim().length > 0 && parseXslToSafeGrains(filters.maxXsl) === null;

  const physicalView = useMemo(
    () =>
      selectVisibleCategories(
        PHYSICAL_CATEGORIES,
        categoryCounts,
        filters.category,
        catQuery,
        physicalExpanded,
      ),
    [categoryCounts, filters.category, catQuery, physicalExpanded],
  );

  const digitalView = useMemo(
    () =>
      selectVisibleCategories(
        DIGITAL_SERVICE_CATEGORIES,
        categoryCounts,
        filters.category,
        catQuery,
        digitalExpanded,
      ),
    [categoryCounts, filters.category, catQuery, digitalExpanded],
  );

  const handleTypeSelect = (nextType: ListingType | 'all') => {
    let nextCategory = filters.category;
    if (nextCategory !== 'all' && nextType !== 'all') {
      const cat = getCategoryBySlug(nextCategory);
      if (cat) {
        const expectedGroup = nextType === 'physical' ? 'physical' : 'digital-service';
        if (cat.group !== expectedGroup) {
          nextCategory = 'all';
        }
      }
    }
    onChange({ ...filters, listingType: nextType, category: nextCategory });
  };

  const handleCategorySelect = (slug: string | 'all') => {
    const nextCategory = filters.category === slug ? 'all' : slug;
    onChange({ ...filters, category: nextCategory });
  };

  const idPrefix = inDrawer ? 'drawer-filter' : 'filter';

  return (
    <aside
      className={inDrawer ? 'filter-sidebar filter-sidebar--in-drawer' : 'filter-sidebar'}
      aria-label="Catalog filters"
    >
      {!inDrawer && (
        <div className="filter-sidebar-head">
          <span className="mono-label" style={{ color: 'var(--ink)' }}>
            FILTER CATALOG
          </span>
          {hasActiveFilters && (
            <button type="button" className="btn btn-xs btn-ghost" onClick={onReset}>
              CLEAR FILTERS
            </button>
          )}
        </div>
      )}

      {/* 1. Listing Type */}
      <div className="filter-section">
        <div className="filter-group-title">LISTING TYPE</div>
        <div className="filter-pill-list" role="group" aria-label="Listing type">
          {TYPE_OPTIONS.map((opt) => {
            const href = browsePath({
              type: opt.value,
              category: filters.category,
              tag: filters.tag,
            });
            return (
              <a
                key={opt.value}
                href={href}
                className={`filter-pill${filters.listingType === opt.value ? ' active' : ''}`}
                aria-current={filters.listingType === opt.value ? 'true' : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  handleTypeSelect(opt.value);
                }}
              >
                {opt.label}
              </a>
            );
          })}
        </div>
      </div>

      {/* 2. Organized 30-Category Directory with Quick Search & Expand Toggles */}
      <div className="filter-section">
        <div className="filter-group-title">CATEGORIES</div>

        <div style={{ marginBottom: '0.55rem' }}>
          <label htmlFor={`${idPrefix}-cat-search`} className="sr-only">
            Filter categories
          </label>
          <input
            id={`${idPrefix}-cat-search`}
            type="search"
            className="input filter-cat-search"
            placeholder="Filter categories…"
            value={catQuery}
            onChange={(e) => setCatQuery(e.target.value)}
          />
        </div>

        {!catQuery.trim() && (
          <div className="filter-cat-list">
            <a
              href={browsePath({
                type: filters.listingType,
                tag: filters.tag,
              })}
              className={`filter-cat-btn${filters.category === 'all' ? ' active' : ''}`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onChange({ ...filters, category: 'all' });
              }}
            >
              <span>All Categories</span>
              <span className="mono-micro muted">{totalActiveCount}</span>
            </a>
          </div>
        )}

        {(filters.listingType === 'all' || filters.listingType === 'physical') &&
          physicalView.visible.length > 0 && (
            <div style={{ marginTop: '0.7rem' }}>
              <div
                className="mono-micro"
                style={{
                  color: 'var(--rust)',
                  marginBottom: '0.3rem',
                  paddingLeft: '0.2rem',
                }}
              >
                PHYSICAL GOODS
              </div>
              <div className="filter-cat-list">
                {physicalView.visible.map((cat) => {
                  const count = categoryCounts.get(cat.slug) ?? 0;
                  const active = filters.category === cat.slug;
                  const href = browsePath({
                    category: active ? undefined : cat.slug,
                    type: filters.listingType,
                    tag: filters.tag,
                  });
                  return (
                    <a
                      key={cat.slug}
                      href={href}
                      className={`filter-cat-btn${active ? ' active' : ''}`}
                      title={cat.description}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
                          return;
                        e.preventDefault();
                        handleCategorySelect(cat.slug);
                      }}
                    >
                      <span>{cat.name}</span>
                      <span className="mono-micro muted">{count}</span>
                    </a>
                  );
                })}
              </div>
              {!catQuery.trim() && PHYSICAL_CATEGORIES.length > COLLAPSED_GROUP_LIMIT && (
                <button
                  type="button"
                  className="filter-cat-toggle"
                  onClick={() => setPhysicalExpanded((v) => !v)}
                >
                  {physicalExpanded
                    ? 'Show fewer −'
                    : `Show all ${PHYSICAL_CATEGORIES.length} +`}
                </button>
              )}
            </div>
          )}

        {(filters.listingType === 'all' ||
          filters.listingType === 'digital' ||
          filters.listingType === 'service') &&
          digitalView.visible.length > 0 && (
            <div style={{ marginTop: '0.8rem' }}>
              <div
                className="mono-micro"
                style={{
                  color: 'var(--rust)',
                  marginBottom: '0.3rem',
                  paddingLeft: '0.2rem',
                }}
              >
                DIGITAL &amp; FIXED SERVICES
              </div>
              <div className="filter-cat-list">
                {digitalView.visible.map((cat) => {
                  const count = categoryCounts.get(cat.slug) ?? 0;
                  const active = filters.category === cat.slug;
                  const href = browsePath({
                    category: active ? undefined : cat.slug,
                    type: filters.listingType,
                    tag: filters.tag,
                  });
                  return (
                    <a
                      key={cat.slug}
                      href={href}
                      className={`filter-cat-btn${active ? ' active' : ''}`}
                      title={cat.description}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
                          return;
                        e.preventDefault();
                        handleCategorySelect(cat.slug);
                      }}
                    >
                      <span>{cat.name}</span>
                      <span className="mono-micro muted">{count}</span>
                    </a>
                  );
                })}
              </div>
              {!catQuery.trim() && DIGITAL_SERVICE_CATEGORIES.length > COLLAPSED_GROUP_LIMIT && (
                <button
                  type="button"
                  className="filter-cat-toggle"
                  onClick={() => setDigitalExpanded((v) => !v)}
                >
                  {digitalExpanded
                    ? 'Show fewer −'
                    : `Show all ${DIGITAL_SERVICE_CATEGORIES.length} +`}
                </button>
              )}
            </div>
          )}

        {catQuery.trim() &&
          physicalView.visible.length === 0 &&
          digitalView.visible.length === 0 && (
            <p className="field-hint" style={{ marginTop: '0.35rem' }}>
              No categories match “{catQuery.trim()}”.
            </p>
          )}
      </div>

      {/* 3. Payment Method */}
      <div className="filter-section">
        <div className="filter-group-title">PAYMENT METHOD</div>
        <div className="filter-pill-list" role="group" aria-label="Payment method">
          {RAIL_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`filter-pill${filters.rail === opt.value ? ' active' : ''}`}
              aria-pressed={filters.rail === opt.value}
              onClick={() => onChange({ ...filters, rail: opt.value })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4. Price Range */}
      <div className="filter-section">
        <div className="filter-group-title">
          PRICE RANGE ({SCRUPLE_SYMBOL} XSL)
        </div>
        <div className="filter-price-row">
          <div>
            <label htmlFor={`${idPrefix}-min-xsl`} className="mono-micro muted">
              MIN XSL
            </label>
            <input
              id={`${idPrefix}-min-xsl`}
              type="text"
              inputMode="decimal"
              className="input input-mono"
              placeholder="0"
              value={filters.minXsl}
              onChange={(e) => onChange({ ...filters, minXsl: e.target.value })}
              style={{ padding: '0.45rem 0.6rem', marginTop: '0.22rem' }}
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-max-xsl`} className="mono-micro muted">
              MAX XSL
            </label>
            <input
              id={`${idPrefix}-max-xsl`}
              type="text"
              inputMode="decimal"
              className="input input-mono"
              placeholder="Any"
              value={filters.maxXsl}
              onChange={(e) => onChange({ ...filters, maxXsl: e.target.value })}
              style={{ padding: '0.45rem 0.6rem', marginTop: '0.22rem' }}
            />
          </div>
        </div>
        {(minInvalid || maxInvalid) && (
          <div className="field-error">
            Enter valid decimal XSL amounts (up to 8 decimal places).
          </div>
        )}
      </div>

      {/* 4. Minimum Rating */}
      <div className="filter-section">
        <div className="filter-group-title">MINIMUM RATING</div>
        <div className="filter-pill-list" role="group" aria-label="Minimum rating">
          {RATING_OPTIONS.map((opt) => (
            <button
              key={String(opt.value)}
              type="button"
              className={`filter-pill${filters.minRating === opt.value ? ' active' : ''}`}
              aria-pressed={filters.minRating === opt.value}
              onClick={() => onChange({ ...filters, minRating: opt.value })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 5. Availability Toggle */}
      <div className="filter-section">
        <div className="filter-group-title">AVAILABILITY</div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={filters.inStockOnly}
            onChange={(e) => onChange({ ...filters, inStockOnly: e.target.checked })}
          />
          <span>In stock / available only</span>
        </label>
      </div>
    </aside>
  );
};
