import React, { useEffect, useMemo, useState } from 'react';
import {
  formatPriceXsl,
  getCategoryBySlug,
  normalizeMintUrl,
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
import { formatExactTimestamp, formatRelativeTime, truncateMiddle } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { browsePath, listingPath, merchantPath, messagesPath, sellPath } from '../lib/routes';
import {
  buildListingJsonLd,
  SITE_NAME,
  stripMarkdownForMeta,
  usePageSeo,
} from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useResolvedMints } from '../state/useMintInfo';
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

  const effectiveMints = useMemo(
    () =>
      listing
        ? listing.ecashMints.length > 0
          ? listing.ecashMints
          : (stall?.ecashMints ?? [])
        : [],
    [listing, stall?.ecashMints],
  );
  const { resolvedMints } = useResolvedMints(effectiveMints);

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

  const merchantName =
    stall?.name?.trim() || getDisplayName(listing?.pubkey ?? normPubkey, merchantProfile);

  const listingJsonLd = useMemo(() => {
    if (!listing) return null;
    return buildListingJsonLd(listing, {
      merchantName,
      reputation: listingRep,
    });
  }, [listing, merchantName, listingRep]);

  const listingMetaDescription = useMemo(() => {
    if (!listing) return 'This listing is no longer available on Scruple Marketplace.';
    const summary = stripMarkdownForMeta(
      listing.summary.trim() || listing.description.trim() || listing.title,
      155,
    );
    return `${formatPriceXsl(listing.priceGrains)} · ${summary}`;
  }, [listing]);

  usePageSeo({
    enabled: Boolean(listing || publicLoaded),
    title: listing
      ? `${listing.title} — ${SITE_NAME}`
      : `Listing Not Found — ${SITE_NAME}`,
    description: listingMetaDescription,
    canonicalPath: listing
      ? listingPath(listing.pubkey, listing.slug)
      : listingPath(normPubkey, slug),
    robots: listing ? 'index, follow' : 'noindex, nofollow',
    ogType: listing ? 'product' : 'website',
    image: listing?.images[0] ?? null,
    imageAlt: listing?.title ?? `${SITE_NAME}`,
    jsonLd: listingJsonLd,
  });

  const goLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  if (!listing) {
    if (!publicLoaded) {
      return (
        <section className="page-section">
          <div className="container">
            <EmptyState
              headingAs="h1"
              eyebrow="LOADING LISTING"
              title="Loading listing…"
              description="Fetching listing details from Scruple Marketplace."
            />
          </div>
        </section>
      );
    }

    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            headingAs="h1"
            eyebrow="404 · LISTING NOT FOUND"
            title="This listing could not be found"
            description="It may have been removed by the seller, or the link may be incorrect."
            actionLabel="RETURN TO CATALOG →"
            onAction={() => onNavigate('/')}
          >
            <a
              href={merchantPath(normPubkey)}
              className="btn btn-sm btn-ghost"
              onClick={(e) => goLink(e, merchantPath(normPubkey))}
            >
              VIEW SELLER STOREFRONT
            </a>
          </EmptyState>
        </div>
      </section>
    );
  }

  const categoryObj = getCategoryBySlug(listing.category);
  const categoryName = categoryObj?.name ?? listing.category;
  const isOwnListing = Boolean(viewerPubkey && viewerPubkey === listing.pubkey);
  const stamp = resolveStamp(listing);

  const activeImageUrl = listing.images[activeImageIdx] ?? null;
  const showActiveImg = Boolean(activeImageUrl && !failedImages.has(activeImageUrl));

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

        {/* 2-Column Editorial Detail Layout (Mobile puts Photo + Title + Purchase Box before long description) */}
        <div className="listing-detail-grid">
          {/* HERO BLOCK: Gallery + Title + Summary (Row 1 Col 1 on desktop, Row 1 on mobile) */}
          <div className="listing-detail-hero">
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
                <p className="listing-detail-summary">{listing.summary}</p>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN on desktop / ROW 2 on mobile: Sticky Purchase Receipt + Merchant Storefront Card */}
          <aside className="listing-purchase-box">
            <div className="receipt">
              <div className={`stamp${stamp.toneClass}`}>{stamp.label}</div>
              <div className="receipt-header">
                {listing.acceptedRails.includes('xsl-ecash') &&
                listing.acceptedRails.includes('xsl-l1')
                  ? 'DIRECT SCRUPLE PAYMENT'
                  : listing.acceptedRails.includes('xsl-l1')
                    ? 'DIRECT ON-CHAIN SCRUPLE PAYMENT'
                    : 'DIRECT SCRUPLE ECASH PAYMENT'}
              </div>

              {/* Price + accepted payment badges */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                  flexWrap: 'wrap',
                  marginBottom: '0.9rem',
                }}
              >
                <ScrupleAmount grains={listing.priceGrains} size="xl" showGrains />
                <RailBadges rails={listing.acceptedRails} />
              </div>

              {/* Action Buttons immediately below price so mobile shows CTA above the fold */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem',
                  marginBottom: '1rem',
                }}
              >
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
                    <a
                      href={sellPath()}
                      className="btn btn-ghost"
                      style={{ width: '100%' }}
                      onClick={(e) => goLink(e, sellPath())}
                    >
                      OPEN SELLER DASHBOARD →
                    </a>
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
                      {stamp.orderable
                        ? listing.acceptedRails.includes('xsl-ecash') &&
                          listing.acceptedRails.includes('xsl-l1')
                          ? 'PLACE PRIVATE ORDER →'
                          : listing.acceptedRails.includes('xsl-l1')
                            ? 'ORDER ON-CHAIN (XSL) →'
                            : 'ORDER WITH ECASH →'
                        : stamp.label}
                    </button>
                    <a
                      href={messagesPath(listing.pubkey)}
                      className="btn btn-ghost"
                      style={{ width: '100%' }}
                      onClick={(e) => goLink(e, messagesPath(listing.pubkey))}
                    >
                      MESSAGE SELLER
                    </a>
                  </>
                )}
              </div>

              {/* Key Metadata Ledger */}
              <dl className="ledger-dl" style={{ marginBottom: '0.9rem' }}>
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

              {listing.acceptedRails.includes('xsl-l1') && (
                <div
                  style={{
                    marginBottom: '0.85rem',
                    padding: '0.5rem 0.65rem',
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                  }}
                >
                  <div className="mono-micro muted" style={{ marginBottom: '0.2rem' }}>
                    ON-CHAIN SCRUPLE (XSL)
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--ink-2)', lineHeight: 1.45 }}>
                    No static address reused — seller provides a fresh Scruple receiving address
                    privately after you place your order.
                  </div>
                </div>
              )}

              {listing.acceptedRails.includes('xsl-ecash') && effectiveMints.length > 0 && (
                <div
                  style={{
                    marginBottom: '0.85rem',
                    padding: '0.5rem 0.65rem',
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                  }}
                >
                  <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                    ACCEPTED ECASH MINTS
                  </div>
                  {effectiveMints.map((mint) => {
                    const info = resolvedMints.get(normalizeMintUrl(mint));
                    const isFed =
                      info?.reachable &&
                      info.federationId &&
                      info.federationIdVerified &&
                      info.guardians.length > 1;
                    return (
                      <div key={mint} style={{ marginBottom: isFed ? '0.25rem' : 0 }}>
                        <div
                          className="mono"
                          style={{
                            fontSize: '0.7rem',
                            color: 'var(--ink-2)',
                            wordBreak: 'break-all',
                          }}
                        >
                          {mint}
                        </div>
                        {isFed && info.federationId && (
                          <div
                            className="mono-micro muted"
                            style={{ fontSize: '0.64rem', marginTop: '0.1rem' }}
                            title={`Federation ID: ${info.federationId}\nGuardians: ${info.guardianUrls.join(', ')}`}
                          >
                            {info.threshold}-of-{info.guardiansTotal} federation · ID{' '}
                            {truncateMiddle(info.federationId, 10, 6)} · any guardian accepted
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                className="mono-micro muted"
                style={{
                  paddingTop: '0.7rem',
                  borderTop: '1px solid var(--line)',
                  lineHeight: 1.45,
                }}
              >
                Direct peer-to-peer Scruple payment to seller · Your shipping address and order
                details are end-to-end encrypted.
              </div>
            </div>

            {/* Merchant Storefront Card */}
            <div className="panel-elevated" style={{ padding: '1.15rem 1.25rem' }}>
              <h2 className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                MERCHANT STOREFRONT
              </h2>

              <a
                href={merchantPath(listing.pubkey)}
                onClick={(e) => goLink(e, merchantPath(listing.pubkey))}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.75rem',
                  marginBottom: '0.75rem',
                  textDecoration: 'none',
                }}
              >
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
              </a>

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
                  <span className="mono-micro muted">NEW SELLER</span>
                )}
                <span className="badge badge-olive">
                  {merchantRep.verifiedOrderCount} VERIFIED{' '}
                  {merchantRep.verifiedOrderCount === 1 ? 'PURCHASE' : 'PURCHASES'}
                </span>
              </div>

              {(stall?.responseTime || stall?.location) && (
                <ul className="middot-meta" style={{ marginBottom: '0.85rem' }}>
                  {stall.location && <li>{stall.location}</li>}
                  {stall.responseTime && <li>RESPONDS {stall.responseTime}</li>}
                </ul>
              )}

              <a
                href={merchantPath(listing.pubkey)}
                className="btn btn-sm btn-subtle"
                style={{ width: '100%' }}
                onClick={(e) => goLink(e, merchantPath(listing.pubkey))}
              >
                VIEW FULL STOREFRONT →
              </a>
            </div>
          </aside>

          {/* DETAILS BLOCK: Description, Deliverables, Shipping, Specs, Tags (Row 2 Col 1 on desktop, Row 3 on mobile) */}
          <div className="listing-detail-details">
            {/* Full Markdown Description */}
            <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
              <h2 className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                DESCRIPTION
              </h2>
              {listing.description.trim() ? (
                <ContentRenderer content={listing.description} onNavigate={onNavigate} />
              ) : (
                <p className="muted">No additional description provided by seller.</p>
              )}
            </div>

            {/* Deliverables & Buyer Requirements (Digital / Fixed Service) */}
            {(listing.listingType !== 'physical' ||
              listing.deliverables.length > 0 ||
              listing.requirements) && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <h2 className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                  DELIVERABLES &amp; BUYER REQUIREMENTS
                </h2>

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
                      WHAT YOU WILL PROVIDE AT CHECKOUT
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{listing.requirements}</div>
                  </div>
                )}

                {listing.deliverables.length === 0 && !listing.requirements && (
                  <p className="muted" style={{ fontSize: '0.92rem' }}>
                    Digital and service delivery details are coordinated privately inside your
                    order.
                  </p>
                )}
              </div>
            )}

            {/* Shipping Zones & Rates Ledger (Physical Goods) */}
            {(listing.listingType === 'physical' || listing.shippingZones.length > 0) && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <h2 className="eyebrow" style={{ marginBottom: '0.85rem' }}>
                  SHIPPING ZONES &amp; RATES
                </h2>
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
                    confirmed directly with the seller inside your private order.
                  </p>
                )}
              </div>
            )}

            {/* Structured Specifications Table */}
            {listing.specs.length > 0 && (
              <div className="panel" style={{ padding: '1.25rem 1.35rem' }}>
                <h2 className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                  SPECIFICATIONS
                </h2>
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
                    <a
                      key={tag}
                      href={browsePath({ tag })}
                      className="filter-pill"
                      onClick={(e) => goLink(e, browsePath({ tag }))}
                    >
                      #{tag}
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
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
