import React, { useEffect, useMemo, useState } from 'react';
import {
  normalizePubkey,
  pubkeyToNpub,
  truncateNpub,
  type ScrupleRail,
} from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { ContentRenderer } from '../components/ContentRenderer';
import { EmptyState } from '../components/EmptyState';
import { ListingCard } from '../components/ListingCard';
import { RailBadges } from '../components/RailBadges';
import { ReviewSection } from '../components/ReviewSection';
import { StarRating } from '../components/StarRating';
import { isSafeHttpLink } from '../lib/content';
import { copyToClipboard, formatCount } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { merchantPath, messagesPath, sellPath } from '../lib/routes';
import {
  buildMerchantJsonLd,
  SITE_NAME,
  stripMarkdownForMeta,
  usePageSeo,
} from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';

type MerchantTab = 'listings' | 'reviews';

export const MerchantPage: React.FC<{
  pubkey: string;
  onNavigate: (path: string) => void;
}> = ({ pubkey, onNavigate }) => {
  const { pubkey: viewerPubkey } = useAuth();
  const {
    publicLoaded,
    getStall,
    getListingsByMerchant,
    getMerchantReputation,
  } = useMarketplace();

  const normPubkey = normalizePubkey(pubkey);
  const profile = useProfile(normPubkey);

  const [tab, setTab] = useState<MerchantTab>('listings');
  const [copiedNpub, setCopiedNpub] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);

  useEffect(() => {
    setTab('listings');
    setBannerFailed(false);
    setCopiedNpub(false);
  }, [normPubkey]);

  const stall = useMemo(
    () => (normPubkey ? getStall(normPubkey) : null),
    [getStall, normPubkey],
  );

  const merchantListings = useMemo(
    () => (normPubkey ? getListingsByMerchant(normPubkey) : []),
    [getListingsByMerchant, normPubkey],
  );

  const activeListings = useMemo(
    () => merchantListings.filter((l) => l.status === 'active'),
    [merchantListings],
  );

  const inactiveListings = useMemo(
    () => merchantListings.filter((l) => l.status !== 'active'),
    [merchantListings],
  );

  const reputation = useMemo(
    () => (normPubkey ? getMerchantReputation(normPubkey) : null),
    [getMerchantReputation, normPubkey],
  );

  const acceptedMints = useMemo(() => {
    const out = new Set<string>();
    for (const m of stall?.ecashMints ?? []) out.add(m);
    for (const l of activeListings) {
      for (const m of l.ecashMints) out.add(m);
    }
    return Array.from(out);
  }, [stall, activeListings]);

  const acceptedRails = useMemo<ScrupleRail[]>(() => {
    const out = new Set<ScrupleRail>();
    for (const r of stall?.acceptedRails ?? []) out.add(r);
    for (const l of activeListings) {
      for (const r of l.acceptedRails) out.add(r);
    }
    const ordered = (['xsl-ecash', 'xsl-l1'] as const).filter((r) => out.has(r));
    return ordered.length > 0 ? [...ordered] : ['xsl-ecash', 'xsl-l1'];
  }, [stall, activeListings]);

  const displayName = normPubkey
    ? stall?.name?.trim() || getDisplayName(normPubkey, profile)
    : '';
  const subtitle = stall?.tagline?.trim() || profile?.about?.trim() || '';
  const bannerUrl = stall?.bannerUrl || profile?.banner || null;

  const merchantDescription = useMemo(() => {
    if (!normPubkey) return 'This storefront could not be found on Scruple Marketplace.';
    const base = stripMarkdownForMeta(
      subtitle ||
        stall?.description?.trim() ||
        `Shop listings from ${displayName} on ${SITE_NAME} with direct Scruple payments.`,
      140,
    );
    const countPart =
      activeListings.length > 0
        ? ` · ${activeListings.length} active ${activeListings.length === 1 ? 'listing' : 'listings'}.`
        : '';
    return `${base}${countPart}`;
  }, [normPubkey, subtitle, stall?.description, displayName, activeListings.length]);

  const merchantJsonLd = useMemo(() => {
    if (!normPubkey || !reputation) return null;
    return buildMerchantJsonLd({
      pubkey: normPubkey,
      name: displayName,
      description: merchantDescription,
      image: bannerUrl || stall?.avatarUrl || profile?.picture || null,
      reputation,
    });
  }, [
    normPubkey,
    reputation,
    displayName,
    merchantDescription,
    bannerUrl,
    stall?.avatarUrl,
    profile?.picture,
  ]);

  const hasStorefrontData = Boolean(stall || profile || merchantListings.length > 0);
  usePageSeo({
    enabled: !normPubkey || hasStorefrontData || publicLoaded,
    title: normPubkey
      ? `${displayName} — ${SITE_NAME}`
      : `Storefront Not Found — ${SITE_NAME}`,
    description: merchantDescription,
    canonicalPath: normPubkey ? merchantPath(normPubkey) : '/merchant',
    robots: normPubkey ? 'index, follow' : 'noindex, nofollow',
    ogType: normPubkey ? 'profile' : 'website',
    image: bannerUrl || stall?.avatarUrl || profile?.picture || null,
    imageAlt: normPubkey ? `${displayName} — ${SITE_NAME}` : SITE_NAME,
    jsonLd: normPubkey ? merchantJsonLd : null,
  });

  const goLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  if (!normPubkey || !reputation) {
    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            headingAs="h1"
            eyebrow="404 · STOREFRONT NOT FOUND"
            title="Storefront address not recognized"
            description="This seller link is not valid. Check the URL or browse the catalog."
            actionLabel="RETURN TO CATALOG →"
            onAction={() => onNavigate('/')}
          />
        </div>
      </section>
    );
  }

  const npub = pubkeyToNpub(normPubkey);
  const websiteUrl = stall?.website || profile?.website || null;
  const safeWebsite = websiteUrl && isSafeHttpLink(websiteUrl) ? websiteUrl : null;
  const isOwner = Boolean(viewerPubkey && viewerPubkey === normPubkey);

  const handleCopyNpub = async () => {
    const ok = await copyToClipboard(npub);
    if (ok) {
      setCopiedNpub(true);
      setTimeout(() => setCopiedNpub(false), 1800);
    }
  };

  return (
    <section className="page-section">
      <div className="container">
        {/* Breadcrumb */}
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <a
            href="/"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onNavigate('/');
            }}
          >
            CATALOG
          </a>
          <span className="sep" aria-hidden="true">
            /
          </span>
          <span>MERCHANT STOREFRONT</span>
          <span className="sep" aria-hidden="true">
            /
          </span>
          <span style={{ color: 'var(--ink)' }}>{displayName}</span>
        </nav>

        {/* Merchant Storefront Banner */}
        <header className="merchant-banner">
          <div className="merchant-banner-cover">
            {bannerUrl && !bannerFailed && (
              <img
                src={bannerUrl}
                alt={`${displayName} storefront cover`}
                referrerPolicy="no-referrer"
                onError={() => setBannerFailed(true)}
              />
            )}
          </div>

          <div className="merchant-banner-body">
            <div className="merchant-banner-id">
              <Avatar
                pubkey={normPubkey}
                profile={profile}
                src={stall?.avatarUrl}
                name={displayName}
                size={68}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span className="eyebrow">MERCHANT STOREFRONT</span>
                  {profile?.nip05 && (
                    <span className="badge badge-olive">{profile.nip05}</span>
                  )}
                </div>

                <h1
                  className="display"
                  style={{
                    fontSize: 'clamp(1.9rem, 3.6vw, 2.85rem)',
                    marginTop: '0.35rem',
                    color: 'var(--ink)',
                  }}
                >
                  {displayName}
                </h1>

                {subtitle && (
                  <p
                    style={{
                      marginTop: '0.4rem',
                      color: 'var(--ink-2)',
                      fontSize: '0.96rem',
                      maxWidth: '62ch',
                    }}
                  >
                    {subtitle}
                  </p>
                )}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.55rem',
                    flexWrap: 'wrap',
                    marginTop: '0.65rem',
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-xs btn-subtle"
                    onClick={() => void handleCopyNpub()}
                    title={`Copy seller ID (${npub})`}
                  >
                    {copiedNpub ? 'COPIED ID ✓' : `${truncateNpub(npub, 12, 8)} · COPY`}
                  </button>

                  <ul className="middot-meta">
                    {stall?.location && <li>{stall.location}</li>}
                    {stall?.responseTime && <li>RESPONDS {stall.responseTime}</li>}
                    {safeWebsite && (
                      <li>
                        <a
                          href={safeWebsite}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          style={{ color: 'var(--rust)', textDecoration: 'underline' }}
                        >
                          {safeWebsite.replace(/^https?:\/\//i, '').replace(/\/+$/, '')} ↗
                        </a>
                      </li>
                    )}
                  </ul>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
              {isOwner ? (
                <a
                  href={sellPath()}
                  className="btn btn-sm"
                  onClick={(e) => goLink(e, sellPath())}
                >
                  MANAGE STOREFRONT →
                </a>
              ) : (
                <a
                  href={messagesPath(normPubkey)}
                  className="btn btn-sm"
                  onClick={(e) => goLink(e, messagesPath(normPubkey))}
                >
                  MESSAGE SELLER →
                </a>
              )}
            </div>
          </div>

          {/* 4-Column Storefront Stats Strip */}
          <div className="merchant-stats-strip">
            <div className="merchant-stat-cell">
              <div className="mkt-ledger-label">ACTIVE LISTINGS</div>
              <div className="mkt-ledger-val">{formatCount(activeListings.length)}</div>
              <div className="mkt-ledger-sub">
                {formatCount(merchantListings.length)} TOTAL PUBLISHED
              </div>
            </div>
            <div className="merchant-stat-cell">
              <div className="mkt-ledger-label">STOREFRONT RATING</div>
              <div
                className="mkt-ledger-val"
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
              >
                <span>
                  {reputation.totalReviews > 0 ? reputation.averageRating.toFixed(1) : 'NEW'}
                </span>
                {reputation.totalReviews > 0 && (
                  <StarRating rating={reputation.averageRating} size="sm" />
                )}
              </div>
              <div className="mkt-ledger-sub">
                {formatCount(reputation.totalReviews)}{' '}
                {reputation.totalReviews === 1 ? 'REVIEW' : 'REVIEWS'}
              </div>
            </div>
            <div className="merchant-stat-cell">
              <div className="mkt-ledger-label">VERIFIED PURCHASES</div>
              <div className="mkt-ledger-val">{formatCount(reputation.verifiedOrderCount)}</div>
              <div className="mkt-ledger-sub">CONFIRMED BY BUYER &amp; SELLER</div>
            </div>
            <div className="merchant-stat-cell">
              <div className="mkt-ledger-label">POSITIVE FEEDBACK</div>
              <div className="mkt-ledger-val">
                {reputation.totalReviews > 0 ? `${reputation.positivePercent}%` : '—'}
              </div>
              <div className="mkt-ledger-sub">
                {reputation.disputeCount > 0
                  ? `${reputation.disputeCount} DISPUTE(S)`
                  : 'ZERO DISPUTES'}
              </div>
            </div>
          </div>
        </header>

        {/* Payment Method & Storefront Policies Grid */}
        <div className="merchant-policies-grid">
          <div className="panel" style={{ padding: '1rem 1.15rem' }}>
            <h2 className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              PAYMENT METHODS
            </h2>
            <div style={{ marginBottom: '0.75rem' }}>
              <RailBadges rails={acceptedRails} />
            </div>

            {acceptedRails.includes('xsl-l1') && (
              <div style={{ marginBottom: acceptedRails.includes('xsl-ecash') ? '0.65rem' : 0 }}>
                <div className="mono-micro muted" style={{ marginBottom: '0.2rem' }}>
                  ON-CHAIN SCRUPLE (XSL)
                </div>
                <p className="field-hint" style={{ marginTop: 0, marginBottom: 0 }}>
                  Fresh per-order receiving address sent privately once your order is accepted — no
                  static address is reused.
                </p>
              </div>
            )}

            {acceptedRails.includes('xsl-ecash') &&
              (acceptedMints.length > 0 ? (
                <div>
                  <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                    ACCEPTED ECASH MINTS
                  </div>
                  {acceptedMints.map((mint) => (
                    <div
                      key={mint}
                      className="mono"
                      style={{ fontSize: '0.72rem', color: 'var(--ink-2)', wordBreak: 'break-all' }}
                    >
                      {mint}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="field-hint" style={{ marginTop: 0, marginBottom: 0 }}>
                  Accepts direct Scruple eCash tokens at checkout.
                </p>
              ))}
          </div>

          <div className="panel" style={{ padding: '1rem 1.15rem' }}>
            <h2 className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              SHIPPING &amp; DISPATCH POLICY
            </h2>
            {stall?.shippingOrigin && (
              <div className="mono-micro" style={{ color: 'var(--ink)', marginBottom: '0.45rem' }}>
                SHIPS FROM: {stall.shippingOrigin}
              </div>
            )}
            <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
              {stall?.shippingPolicy?.trim() ||
                'Shipping timelines, carriers, and regional zones are specified on each individual listing.'}
            </p>
          </div>

          <div className="panel" style={{ padding: '1rem 1.15rem' }}>
            <h2 className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              RETURNS &amp; SERVICE TERMS
            </h2>
            <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
              {stall?.returnPolicy?.trim() ||
                'Direct peer-to-peer agreement between buyer and seller. Message the seller with any questions before ordering.'}
            </p>
          </div>
        </div>

        {/* Storefront About / Bio (when configured) */}
        {stall?.description?.trim() && (
          <div className="panel" style={{ padding: '1.2rem 1.35rem', marginBottom: '1.5rem' }}>
            <h2 className="eyebrow" style={{ marginBottom: '0.7rem' }}>
              ABOUT {displayName.toUpperCase()}
            </h2>
            <ContentRenderer content={stall.description} onNavigate={onNavigate} />
          </div>
        )}

        {/* Segmented Tabs: Active Listings | Reviews & Reputation */}
        <div className="panel" style={{ marginBottom: '1.25rem' }}>
          <div className="segmented-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'listings'}
              className={`segmented-tab${tab === 'listings' ? ' active' : ''}`}
              onClick={() => setTab('listings')}
            >
              ACTIVE LISTINGS ({activeListings.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'reviews'}
              className={`segmented-tab${tab === 'reviews' ? ' active' : ''}`}
              onClick={() => setTab('reviews')}
            >
              REVIEWS &amp; REPUTATION ({reputation.totalReviews})
            </button>
          </div>
        </div>

        {tab === 'listings' ? (
          <>
            {activeListings.length === 0 ? (
              <EmptyState
                eyebrow="NO ACTIVE LISTINGS"
                title="No active listings right now"
                description={
                  isOwner
                    ? 'Publish your first physical product, digital download, or fixed-scope service from the Merchant Dashboard.'
                    : 'This merchant does not currently have active listings open for purchase.'
                }
                actionLabel={isOwner ? 'PUBLISH A LISTING →' : 'BROWSE FULL CATALOG →'}
                onAction={() => onNavigate(isOwner ? sellPath() : '/')}
              />
            ) : (
              <>
                <h2 className="sr-only">Active Listings</h2>
                <div className="listing-grid">
                  {activeListings.map((listing) => (
                    <ListingCard
                      key={listing.addressTag}
                      listing={listing}
                      onNavigate={onNavigate}
                    />
                  ))}
                </div>
              </>
            )}

            {inactiveListings.length > 0 && (
              <div style={{ marginTop: '2rem' }}>
                <div className="sec-head">
                  <div className="sec-head-left">
                    <span className="sec-index">ARCHIVE</span>
                    <h2 className="sec-title">
                      Paused &amp; <em>Sold Out</em> ({inactiveListings.length})
                    </h2>
                  </div>
                </div>
                <div className="listing-grid">
                  {inactiveListings.map((listing) => (
                    <ListingCard
                      key={listing.addressTag}
                      listing={listing}
                      onNavigate={onNavigate}
                      showStatusBadge
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <ReviewSection merchantPubkey={normPubkey} onNavigate={onNavigate} />
        )}
      </div>
    </section>
  );
};
