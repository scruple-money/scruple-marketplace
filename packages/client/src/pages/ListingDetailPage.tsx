import React, { useEffect, useMemo, useState } from 'react';
import {
  DUST_FLOOR_GRAINS_NUMBER,
  formatGrains,
  getCategoryBySlug,
  isBelowL1DustFloor,
  normalizePubkey,
  SCRUPLE_SYMBOL,
  truncateNpub,
  type ListingType,
  type MarketplaceListing,
  type PhysicalCondition,
} from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { ContentRenderer } from '../components/ContentRenderer';
import { EmptyState } from '../components/EmptyState';
import { ListingEditorModal } from '../components/ListingEditorModal';
import { RailBadges } from '../components/RailBadges';
import { ReviewSection } from '../components/ReviewSection';
import { ScrupleAmount } from '../components/ScrupleAmount';
import { StarRating } from '../components/StarRating';
import { StatusBadge } from '../components/StatusBadge';
import { formatExactTimestamp, formatRelativeTime } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { browsePath, merchantPath, messagesPath, sellPath } from '../lib/routes';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';

const TYPE_DISPLAY: Record<ListingType, string> = {
  physical: 'Physical Good',
  digital: 'Digital Product',
  service: 'Fixed Service',
};

const CONDITION_DISPLAY: Record<PhysicalCondition, string> = {
  new: 'New',
  'like-new': 'Like New',
  used: 'Used',
  handmade: 'Handmade',
};

function resolveStamp(listing: MarketplaceListing): {
  label: string;
  toneClass: string;
  orderable: boolean;
} {
  if (listing.status === 'sold') {
    return { label: 'SOLD OUT', toneClass: '', orderable: false };
  }
  if (listing.status === 'paused') {
    return { label: 'PAUSED', toneClass: ' stamp-gold', orderable: false };
  }
  if (listing.stock !== null && listing.stock <= 0) {
    return { label: 'OUT OF STOCK', toneClass: '', orderable: false };
  }
  if (listing.listingType === 'physical') {
    return { label: 'IN STOCK', toneClass: ' stamp-olive', orderable: true };
  }
  return { label: 'AVAILABLE', toneClass: ' stamp-olive', orderable: true };
}

export const ListingDetailPage: React.FC<{
  pubkey: string;
  slug: string;
  onNavigate: (path: string) => void;
  onStartCheckout: (listing: MarketplaceListing) => void;
}> = ({ pubkey, slug, onNavigate, onStartCheckout }) => {
  const { pubkey: viewerPubkey } = useAuth();
  const {
    publicLoaded,
    getListing,
    getStall,
    getMerchantReputation,
    getListingReputation,
  } = useMarketplace();

  const normPubkey = normalizePubkey(pubkey) ?? pubkey;
  const listing = getListing(normPubkey, slug);
  const merchantProfile = useProfile(normPubkey);
  const stall = getStall(normPubkey, listing?.stallId ?? undefined);

  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const [editModalOpen, setEditModalOpen] = useState(false);

  useEffect(() => {
    setActiveImageIdx(0);
    setFailedImages(new Set());
  }, [normPubkey, slug]);

  const merchantRep = useMemo(
    () => getMerchantReputation(normPubkey),
    [getMerchantReputation, normPubkey],
  );
  const listingRep = useMemo(
    () => (listing ? getListingReputation(listing.addressTag) : null),
    [getListingReputation, listing],
  );

  if (!listing) {
    if (!publicLoaded) {
      return (
        <section className="page-section">
          <div className="container">
            <EmptyState
              eyebrow="SYNCING RELAY"
              title="Loading listing…"
              description="Fetching this signed kind: 30402 listing from the Scruple Marketplace relay."
            />
          </div>
        </section>
      );
    }

    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            eyebrow="404 · LISTING NOT FOUND"
            title="This listing could not be found"
            description="It may have been removed by the merchant via NIP-09 deletion, or the URL slug is incorrect."
            actionLabel="RETURN TO CATALOG →"
            onAction={() => onNavigate('/')}
          >
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => onNavigate(merchantPath(normPubkey))}
            >
              VIEW MERCHANT STOREFRONT
            </button>
          </EmptyState>
        </div>
      </section>
    );
  }

  const categoryObj = getCategoryBySlug(listing.category);
  const categoryName = categoryObj?.name ?? listing.category;
  const merchantName = stall?.name?.trim() || getDisplayName(listing.pubkey, merchantProfile);
  const isOwnListing = Boolean(viewerPubkey && viewerPubkey === listing.pubkey);
  const stamp = resolveStamp(listing);
  const belowDust = isBelowL1DustFloor(listing.priceGrains);

  const effectiveMints =
    listing.ecashMints.length > 0 ? listing.ecashMints : stall?.ecashMints ?? [];
  const activeImageUrl = listing.images[activeImageIdx] ?? null;
  const showActiveImg = Boolean(activeImageUrl && !failedImages.has(activeImageUrl));

  const goLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <section className="page-section">
      <div className="container">
        {/* Breadcrumb */}
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <a href="/" onClick={(e) => goLink(e, '/')}>
            CATALOG
          </a>
          <span className="sep" aria-hidden="true">
            /
          </span>
          <a
            href={browsePath({ category: listing.category })}
            onClick={(e) => goLink(e, browsePath({ category: listing.category }))}
          >
            {categoryName}
          </a>
          <span className="sep" aria-hidden="true">
            /
          </span>
          <span style={{ color: 'var(--ink)' }}>{listing.title}</span>
        </nav>

        {/* 2-Column Editorial Detail Layout */}
        <div className="listing-detail-grid">
          {/* LEFT COLUMN */}
          <div className="listing-detail-main">
            {/* Interactive Photo Gallery */}
            <div className="listing-gallery">
              <div className="listing-gallery-main">
                {showActiveImg && activeImageUrl ? (
                  <img
                    src={activeImageUrl}
                    alt={`${listing.title} — photo ${activeImageIdx + 1}`}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedImages((prev) => {
                        const next = new Set(prev);
                        next.add(activeImageUrl);
                        return next;
                      })
                    }
                  />
                ) : (
                  <div className="listing-card-placeholder" style={{ minHeight: '260px' }}>
                    <span className="glyph" style={{ fontSize: '4rem', color: 'var(--rust)' }}>
                      {SCRUPLE_SYMBOL}
                    </span>
                    <span
                      className="mono-micro"
                      style={{
                        padding: '0.2rem 0.6rem',
                        border: '1px solid var(--line-strong)',
                        background: 'var(--paper-hi)',
                        color: 'var(--ink-2)',
                      }}
                    >
                      {categoryName} · {TYPE_DISPLAY[listing.listingType]}
                    </span>
                  </div>
                )}
              </div>

              {listing.images.length > 1 && (
                <div className="listing-gallery-thumbs" role="list" aria-label="Listing images">
                  {listing.images.map((imgUrl, idx) => (
                    <button
                      key={`${imgUrl}-${idx}`}
                      type="button"
                      className={`listing-gallery-thumb${idx === activeImageIdx ? ' active' : ''}`}
                      aria-label={`View photo ${idx + 1} of ${listing.images.length}`}
                      aria-current={idx === activeImageIdx ? 'true' : undefined}
                      onClick={() => setActiveImageIdx(idx)}
                    >
                      <img src={imgUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Title & Editorial Intro */}
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  flexWrap: 'wrap',
                }}
              >
                <span className="badge badge-neutral">
                  {TYPE_DISPLAY[listing.listingType].toUpperCase()}
                </span>
                <a
                  href={browsePath({ category: listing.category })}
                  className="badge badge-rust"
                  style={{ textDecoration: 'none' }}
                  onClick={(e) => goLink(e, browsePath({ category: listing.category }))}
                >
                  {categoryName}
                </a>
                <StatusBadge status={listing.status} />
                {listingRep && listingRep.totalReviews > 0 && (
                  <StarRating
                    rating={listingRep.averageRating}
                    count={listingRep.totalReviews}
                    size="sm"
                    showNumeric
                  />
                )}
                <span
                  className="mono-micro muted"
                  title={formatExactTimestamp(listing.publishedAt)}
                >
                  LISTED {formatRelativeTime(listing.publishedAt).toUpperCase()}
                </span>
              </div>

              <h1 className="listing-detail-title">{listing.title}</h1>

              {listing.summary && (
                <p
                  style={{
                    marginTop: '0.65rem',
                    fontSize: '1.05rem',
                    lineHeight: 1.55,
                    color: 'var(--ink-2)',
                  }}
                >
                  {listing.summary}
                </p>
              )}
            </div>

            {/* Full Markdown Description */}
            <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
              <div className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                DESCRIPTION
              </div>
              {listing.description.trim() ? (
                <ContentRenderer content={listing.description} onNavigate={onNavigate} />
              ) : (
                <p className="muted">No additional description provided by merchant.</p>
              )}
            </div>

            {/* Deliverables & Buyer Requirements (Digital / Fixed Service) */}
            {(listing.listingType !== 'physical' ||
              listing.deliverables.length > 0 ||
              listing.requirements) && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <div className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                  DELIVERABLES &amp; BUYER REQUIREMENTS
                </div>

                {listing.deliverables.length > 0 && (
                  <div style={{ marginBottom: listing.requirements ? '1rem' : 0 }}>
                    <div className="mono-micro muted" style={{ marginBottom: '0.5rem' }}>
                      INCLUDED IN THIS FIXED PRICE
                    </div>
                    <ul className="listing-deliverables-list">
                      {listing.deliverables.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {listing.requirements && (
                  <div className="callout callout-olive">
                    <div
                      className="mono-micro"
                      style={{ color: 'var(--olive)', marginBottom: '0.35rem' }}
                    >
                      WHAT YOU WILL PROVIDE AT ENCRYPTED CHECKOUT
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{listing.requirements}</div>
                  </div>
                )}

                {listing.deliverables.length === 0 && !listing.requirements && (
                  <p className="muted" style={{ fontSize: '0.92rem' }}>
                    Digital/service handoff details are coordinated directly via the encrypted
                    NIP-59 order workbench.
                  </p>
                )}
              </div>
            )}

            {/* Shipping Zones & Rates Ledger (Physical Goods) */}
            {(listing.listingType === 'physical' || listing.shippingZones.length > 0) && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <div className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                  SHIPPING ZONES &amp; RATES
                </div>
                {listing.shippingZones.length > 0 ? (
                  <div className="listing-shipping-list">
                    {listing.shippingZones.map((zone) => (
                      <div key={zone.id} className="listing-shipping-row">
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{zone.name}</div>
                          <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                            {zone.regions.length > 0 ? zone.regions.join(', ') : 'All regions'}
                            {zone.eta ? ` · ETA: ${zone.eta}` : ''}
                          </div>
                        </div>
                        <div style={{ flexShrink: 0 }}>
                          {zone.priceGrains === 0 ? (
                            <span className="badge badge-olive">FREE SHIPPING</span>
                          ) : (
                            <ScrupleAmount grains={zone.priceGrains} size="sm" />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted" style={{ fontSize: '0.92rem' }}>
                    No fixed shipping zones configured — shipping rate and courier details will be
                    confirmed directly with the merchant inside your encrypted order.
                  </p>
                )}
              </div>
            )}

            {/* Structured Specifications Table */}
            {listing.specs.length > 0 && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                  SPECIFICATIONS
                </div>
                <dl className="ledger-dl">
                  {listing.specs.map((spec, idx) => (
                    <div key={`${spec.label}-${idx}`} className="ledger-row">
                      <dt>{spec.label}</dt>
                      <dd>{spec.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            {/* Clickable Tags */}
            {listing.tags.length > 0 && (
              <div>
                <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                  LISTING TAGS
                </div>
                <div className="listing-tags">
                  {listing.tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="filter-pill"
                      onClick={() => onNavigate(browsePath({ query: tag }))}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Sticky Stamped Purchase Receipt + Merchant Storefront Card */}
          <aside className="listing-purchase-box">
            <div className="receipt">
              <div className={`stamp${stamp.toneClass}`}>{stamp.label}</div>
              <div className="receipt-header">DIRECT SCRUPLE SETTLEMENT · NON-CUSTODIAL</div>

              {/* Price */}
              <div style={{ marginBottom: '1rem' }}>
                <ScrupleAmount grains={listing.priceGrains} size="xl" showGrains />
              </div>

              {/* Accepted Payment Rails */}
              <div style={{ marginBottom: '0.95rem' }}>
                <div className="mono-micro muted" style={{ marginBottom: '0.38rem' }}>
                  ACCEPTED PAYMENT RAILS
                </div>
                <RailBadges rails={listing.acceptedRails} />

                {listing.acceptedRails.includes('xsl-ecash') && effectiveMints.length > 0 && (
                  <div
                    style={{
                      marginTop: '0.55rem',
                      padding: '0.5rem 0.65rem',
                      border: '1px solid var(--line)',
                      background: 'var(--paper)',
                    }}
                  >
                    <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                      ACCEPTED SIP-0002 MINTS
                    </div>
                    {effectiveMints.map((mint) => (
                      <div
                        key={mint}
                        className="mono"
                        style={{
                          fontSize: '0.7rem',
                          color: 'var(--ink-2)',
                          wordBreak: 'break-all',
                        }}
                      >
                        {mint}
                      </div>
                    ))}
                  </div>
                )}

                {belowDust && (
                  <div className="callout callout-gold" style={{ marginTop: '0.65rem', fontSize: '0.84rem' }}>
                    Sub-dust price (&lt; {formatGrains(DUST_FLOOR_GRAINS_NUMBER)}). Settle instantly
                    via <strong>SIP-0002 eCash</strong> to avoid the Scruple L1 dust floor.
                  </div>
                )}
              </div>

              {/* Key Metadata Ledger */}
              <dl className="ledger-dl" style={{ marginBottom: '1.1rem' }}>
                <div className="ledger-row">
                  <dt>TYPE</dt>
                  <dd>{TYPE_DISPLAY[listing.listingType]}</dd>
                </div>
                {listing.listingType === 'physical' && listing.condition && (
                  <div className="ledger-row">
                    <dt>CONDITION</dt>
                    <dd>{CONDITION_DISPLAY[listing.condition]}</dd>
                  </div>
                )}
                {listing.turnaround && (
                  <div className="ledger-row">
                    <dt>TURNAROUND</dt>
                    <dd>{listing.turnaround}</dd>
                  </div>
                )}
                {(listing.location || stall?.shippingOrigin) && (
                  <div className="ledger-row">
                    <dt>{listing.listingType === 'physical' ? 'SHIPS FROM' : 'LOCATION'}</dt>
                    <dd>{listing.location || stall?.shippingOrigin}</dd>
                  </div>
                )}
                {listing.listingType === 'physical' && (
                  <div className="ledger-row">
                    <dt>STOCK</dt>
                    <dd>
                      {listing.stock === null
                        ? 'Available'
                        : listing.stock > 0
                          ? `${listing.stock} available`
                          : 'Out of stock'}
                    </dd>
                  </div>
                )}
              </dl>

              {/* Action Buttons */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {isOwnListing ? (
                  <>
                    <button
                      type="button"
                      className="btn"
                      style={{ width: '100%' }}
                      onClick={() => setEditModalOpen(true)}
                    >
                      EDIT LISTING
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ width: '100%' }}
                      onClick={() => onNavigate(sellPath())}
                    >
                      OPEN MERCHANT DASHBOARD →
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn"
                      style={{ width: '100%' }}
                      disabled={!stamp.orderable}
                      onClick={() => onStartCheckout(listing)}
                    >
                      {stamp.orderable ? 'ORDER WITH SCRUPLE →' : stamp.label}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ width: '100%' }}
                      onClick={() => onNavigate(messagesPath(listing.pubkey))}
                    >
                      MESSAGE MERCHANT
                    </button>
                  </>
                )}
              </div>

              <div
                className="mono-micro muted"
                style={{
                  marginTop: '0.85rem',
                  paddingTop: '0.7rem',
                  borderTop: '1px solid var(--line)',
                  lineHeight: 1.45,
                }}
              >
                ZERO ESCROW · SHIPPING ADDRESSES &amp; BRIEFS TRAVEL EXCLUSIVELY IN NIP-59 GIFT
                WRAPS
              </div>
            </div>

            {/* Merchant Storefront Card */}
            <div className="panel-elevated" style={{ padding: '1.15rem 1.25rem' }}>
              <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                MERCHANT STOREFRONT
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
                <Avatar
                  pubkey={listing.pubkey}
                  profile={merchantProfile}
                  src={stall?.avatarUrl}
                  name={merchantName}
                  size={46}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontFamily: 'var(--display)',
                      fontSize: '1.4rem',
                      lineHeight: 1.05,
                      color: 'var(--ink)',
                    }}
                  >
                    {merchantName}
                  </div>
                  <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                    {truncateNpub(listing.pubkey, 10, 6)}
                  </div>
                </div>
              </div>

              {stall?.tagline && (
                <p style={{ fontSize: '0.88rem', color: 'var(--ink-2)', marginBottom: '0.75rem' }}>
                  {stall.tagline}
                </p>
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                  paddingBlock: '0.6rem',
                  borderTop: '1px dashed var(--line-strong)',
                  borderBottom: '1px dashed var(--line-strong)',
                  marginBottom: '0.85rem',
                }}
              >
                {merchantRep.totalReviews > 0 ? (
                  <StarRating
                    rating={merchantRep.averageRating}
                    count={merchantRep.totalReviews}
                    size="sm"
                    showNumeric
                  />
                ) : (
                  <span className="mono-micro muted">NEW MERCHANT</span>
                )}
                <span className="badge badge-olive">
                  {merchantRep.verifiedOrderCount} VERIFIED{' '}
                  {merchantRep.verifiedOrderCount === 1 ? 'ORDER' : 'ORDERS'}
                </span>
              </div>

              {(stall?.responseTime || stall?.location) && (
                <ul className="middot-meta" style={{ marginBottom: '0.85rem' }}>
                  {stall.location && <li>{stall.location}</li>}
                  {stall.responseTime && <li>RESPONDS {stall.responseTime}</li>}
                </ul>
              )}

              <button
                type="button"
                className="btn btn-sm btn-subtle"
                style={{ width: '100%' }}
                onClick={() => onNavigate(merchantPath(listing.pubkey))}
              >
                VIEW FULL STOREFRONT →
              </button>
            </div>
          </aside>
        </div>

        {/* Listing Reviews & Verified Reputation Section */}
        <ReviewSection
          merchantPubkey={listing.pubkey}
          listingAddress={listing.addressTag}
          listingTitle={listing.title}
          defaultListingType={listing.listingType}
          onNavigate={onNavigate}
        />

        {/* Inline Edit Modal when viewing own listing */}
        {isOwnListing && (
          <ListingEditorModal
            open={editModalOpen}
            onClose={() => setEditModalOpen(false)}
            initialListing={listing}
            defaultStall={stall}
          />
        )}
      </div>
    </section>
  );
};
