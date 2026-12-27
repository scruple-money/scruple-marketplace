import React, { useEffect, useMemo, useState } from 'react';
import {
  normalizePubkey,
  pubkeyToNpub,
  truncateNpub,
} from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { ContentRenderer } from '../components/ContentRenderer';
import { EmptyState } from '../components/EmptyState';
import { ListingCard } from '../components/ListingCard';
import { RailBadges } from '../components/RailBadges';
import { ReviewSection } from '../components/ReviewSection';
import { StarRating } from '../components/StarRating';
import { isSafeHttpLink } from '../lib/content';
import {
  copyToClipboard,
  explorerAddressUrl,
  formatCount,
  truncateMiddle,
} from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { messagesPath, sellPath } from '../lib/routes';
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
    config,
    getStall,
    getListingsByMerchant,
    getMerchantReputation,
  } = useMarketplace();

  const normPubkey = normalizePubkey(pubkey);
  const profile = useProfile(normPubkey);

  const [tab, setTab] = useState<MerchantTab>('listings');
  const [copiedNpub, setCopiedNpub] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);

  useEffect(() => {
    setTab('listings');
    setBannerFailed(false);
    setCopiedNpub(false);
    setCopiedAddr(false);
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

  const acceptedRails = useMemo(() => {
    if (stall?.acceptedRails && stall.acceptedRails.length > 0) {
      return stall.acceptedRails;
    }
    const inferred = new Set<'xsl-l1' | 'xsl-ecash'>();
    for (const l of activeListings) {
      for (const r of l.acceptedRails) inferred.add(r);
    }
    return inferred.size > 0 ? Array.from(inferred) : (['xsl-l1'] as const);
  }, [stall, activeListings]);

  if (!normPubkey || !reputation) {
    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            eyebrow="INVALID MERCHANT KEY"
            title="Storefront address not recognized"
            description="Merchant routes require a valid 64-hex Nostr public key or npub."
            actionLabel="RETURN TO CATALOG →"
            onAction={() => onNavigate('/')}
          />
        </div>
      </section>
    );
  }

  const npub = pubkeyToNpub(normPubkey);
  const displayName = stall?.name?.trim() || getDisplayName(normPubkey, profile);
  const subtitle = stall?.tagline?.trim() || profile?.about?.trim() || '';
  const bannerUrl = stall?.bannerUrl || profile?.banner || null;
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

  const handleCopyAddress = async () => {
    if (!stall?.xslAddress) return;
    const ok = await copyToClipboard(stall.xslAddress);
    if (ok) {
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1800);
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
                  <span className="eyebrow">
                    {stall ? 'VERIFIED STOREFRONT · KIND 30017' : 'NOSTR MERCHANT IDENTITY'}
                  </span>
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
                    title={`Copy ${npub}`}
                  >
                    {copiedNpub ? 'COPIED NPUB ✓' : `${truncateNpub(npub, 12, 8)} · COPY`}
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
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onNavigate(sellPath())}
                >
                  MANAGE STOREFRONT →
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onNavigate(messagesPath(normPubkey))}
                >
                  MESSAGE MERCHANT →
                </button>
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
              <div className="mkt-ledger-label">VERIFIED ORDERS</div>
              <div className="mkt-ledger-val">{formatCount(reputation.verifiedOrderCount)}</div>
              <div className="mkt-ledger-sub">MUTUAL KIND 30403 PROOFS</div>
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

        {/* Settlement Rails & Storefront Policies Grid */}
        <div className="merchant-policies-grid">
          <div className="panel" style={{ padding: '1rem 1.15rem' }}>
            <div className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              SCRUPLE SETTLEMENT RAILS
            </div>
            <div style={{ marginBottom: '0.75rem' }}>
              <RailBadges rails={acceptedRails} />
            </div>

            {stall?.xslAddress ? (
              <div style={{ marginBottom: '0.65rem' }}>
                <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                  DEFAULT L1 BECH32M ADDRESS
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <code className="inline-code" title={stall.xslAddress}>
                    {truncateMiddle(stall.xslAddress, 14, 10)}
                  </code>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => void handleCopyAddress()}
                  >
                    {copiedAddr ? 'COPIED ✓' : 'COPY'}
                  </button>
                  <a
                    href={explorerAddressUrl(
                      stall.xslAddress,
                      config.explorerUrl,
                      config.scrupleNetwork,
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono-micro"
                    style={{ color: 'var(--rust)', textDecoration: 'underline' }}
                  >
                    EXPLORER ↗
                  </a>
                </div>
              </div>
            ) : (
              <p className="field-hint" style={{ marginTop: 0, marginBottom: '0.5rem' }}>
                Merchant provides a fresh L1 receiving address upon accepting encrypted orders.
              </p>
            )}

            {stall?.ecashMints && stall.ecashMints.length > 0 && (
              <div>
                <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                  ACCEPTED SIP-0002 ECASH MINTS
                </div>
                {stall.ecashMints.map((mint) => (
                  <div
                    key={mint}
                    className="mono"
                    style={{ fontSize: '0.72rem', color: 'var(--ink-2)', wordBreak: 'break-all' }}
                  >
                    {mint}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="panel" style={{ padding: '1rem 1.15rem' }}>
            <div className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              SHIPPING &amp; DISPATCH POLICY
            </div>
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
            <div className="eyebrow" style={{ marginBottom: '0.65rem' }}>
              RETURNS &amp; SERVICE TERMS
            </div>
            <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
              {stall?.returnPolicy?.trim() ||
                'Direct peer-to-peer agreement between buyer and merchant. Message the merchant with any scope questions prior to checkout.'}
            </p>
          </div>
        </div>

        {/* Storefront About / Bio (when configured) */}
        {stall?.description?.trim() && (
          <div className="panel" style={{ padding: '1.2rem 1.35rem', marginBottom: '1.5rem' }}>
            <div className="eyebrow" style={{ marginBottom: '0.7rem' }}>
              ABOUT {displayName.toUpperCase()}
            </div>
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
              <div className="listing-grid">
                {activeListings.map((listing) => (
                  <ListingCard
                    key={listing.addressTag}
                    listing={listing}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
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
