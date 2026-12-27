import React from 'react';
import {
  getCategoriesByGroup,
  getCategoryBySlug,
  parseXslToSafeGrains,
  SCRUPLE_SYMBOL,
  type ListingType,
  type ScrupleRail,
} from '@scruple-marketplace/shared';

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
}

const PHYSICAL_CATEGORIES = getCategoriesByGroup('physical');
const DIGITAL_SERVICE_CATEGORIES = getCategoriesByGroup('digital-service');

const TYPE_OPTIONS: ReadonlyArray<{ value: ListingType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'physical', label: 'Physical Goods' },
  { value: 'digital', label: 'Digital Products' },
  { value: 'service', label: 'Fixed Services' },
];

const RAIL_OPTIONS: ReadonlyArray<{ value: ScrupleRail | 'all'; label: string }> = [
  { value: 'all', label: 'All Rails' },
  { value: 'xsl-l1', label: 'Layer 1 (XSL)' },
  { value: 'xsl-ecash', label: 'SIP-0002 eCash' },
];

const RATING_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: 'Any' },
  { value: 4, label: '4★+' },
  { value: 4.5, label: '4.5★+' },
];

export const FilterSidebar: React.FC<FilterSidebarProps> = ({
  filters,
  onChange,
  onReset,
  categoryCounts,
  totalActiveCount,
  hasActiveFilters,
}) => {
  const minInvalid =
    filters.minXsl.trim().length > 0 && parseXslToSafeGrains(filters.minXsl) === null;
  const maxInvalid =
    filters.maxXsl.trim().length > 0 && parseXslToSafeGrains(filters.maxXsl) === null;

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

  return (
    <aside className="filter-sidebar" aria-label="Catalog filters">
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

      {/* 1. Listing Type */}
      <div className="filter-section">
        <div className="filter-group-title">LISTING TYPE</div>
        <div className="filter-pill-list" role="group" aria-label="Listing type">
          {TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`filter-pill${filters.listingType === opt.value ? ' active' : ''}`}
              aria-pressed={filters.listingType === opt.value}
              onClick={() => handleTypeSelect(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2. Organized Categories */}
      <div className="filter-section">
        <div className="filter-group-title">CATEGORIES</div>
        <div className="filter-cat-list">
          <button
            type="button"
            className={`filter-cat-btn${filters.category === 'all' ? ' active' : ''}`}
            onClick={() => onChange({ ...filters, category: 'all' })}
          >
            <span>All Categories</span>
            <span className="mono-micro muted">{totalActiveCount}</span>
          </button>
        </div>

        {(filters.listingType === 'all' || filters.listingType === 'physical') && (
          <div style={{ marginTop: '0.75rem' }}>
            <div
              className="mono-micro"
              style={{
                color: 'var(--rust)',
                marginBottom: '0.32rem',
                paddingLeft: '0.2rem',
              }}
            >
              PHYSICAL GOODS
            </div>
            <div className="filter-cat-list">
              {PHYSICAL_CATEGORIES.map((cat) => {
                const count = categoryCounts.get(cat.slug) ?? 0;
                const active = filters.category === cat.slug;
                return (
                  <button
                    key={cat.slug}
                    type="button"
                    className={`filter-cat-btn${active ? ' active' : ''}`}
                    title={cat.description}
                    onClick={() => handleCategorySelect(cat.slug)}
                  >
                    <span>{cat.name}</span>
                    <span className="mono-micro muted">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(filters.listingType === 'all' ||
          filters.listingType === 'digital' ||
          filters.listingType === 'service') && (
          <div style={{ marginTop: '0.85rem' }}>
            <div
              className="mono-micro"
              style={{
                color: 'var(--rust)',
                marginBottom: '0.32rem',
                paddingLeft: '0.2rem',
              }}
            >
              DIGITAL &amp; FIXED SERVICES
            </div>
            <div className="filter-cat-list">
              {DIGITAL_SERVICE_CATEGORIES.map((cat) => {
                const count = categoryCounts.get(cat.slug) ?? 0;
                const active = filters.category === cat.slug;
                return (
                  <button
                    key={cat.slug}
                    type="button"
                    className={`filter-cat-btn${active ? ' active' : ''}`}
                    title={cat.description}
                    onClick={() => handleCategorySelect(cat.slug)}
                  >
                    <span>{cat.name}</span>
                    <span className="mono-micro muted">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 3. Payment Rail */}
      <div className="filter-section">
        <div className="filter-group-title">PAYMENT RAIL</div>
        <div className="filter-pill-list" role="group" aria-label="Payment rail">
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
            <label htmlFor="filter-min-xsl" className="mono-micro muted">
              MIN XSL
            </label>
            <input
              id="filter-min-xsl"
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
            <label htmlFor="filter-max-xsl" className="mono-micro muted">
              MAX XSL
            </label>
            <input
              id="filter-max-xsl"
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

      {/* 5. Minimum Rating */}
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

      {/* 6. Availability Toggle */}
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
