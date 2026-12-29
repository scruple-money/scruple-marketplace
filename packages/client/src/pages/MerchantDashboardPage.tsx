import React, { useMemo, useState } from 'react';
import {
  getCategoryBySlug,
  NOSTR_KINDS,
  parseListingEvent,
  parseStallEvent,
  SCRUPLE_SYMBOL,
  type ListingStatus,
  type MarketplaceListing,
  type MarketplaceListingInput,
  type ModerationStatus,
  type OrderAction,
} from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { EmptyState } from '../components/EmptyState';
import { ListingEditorModal } from '../components/ListingEditorModal';
import { RailBadges } from '../components/RailBadges';
import { ScrupleAmount } from '../components/ScrupleAmount';
import { StallSettingsModal } from '../components/StallSettingsModal';
import { StarRating } from '../components/StarRating';
import { StatusBadge } from '../components/StatusBadge';
import { formatCount, formatRelativeTime, truncateMiddle } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { listingPath, merchantPath, ordersPath, sellPath } from '../lib/routes';
import { usePageSeo } from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';

type DashboardFilter = 'all' | 'approved' | 'pending' | 'rejected' | 'removed' | 'paused_sold';

interface MergedMerchantListing {
  listing: MarketplaceListing;
  moderationStatus: ModerationStatus;
  moderationReason: string;
  moderatedAt: number | null;
}

const SELLER_PRIMARY_ACTIONS: ReadonlySet<OrderAction> = new Set([
  'accept',
  'confirm_payment',
  'fulfill',
]);

function listingToInputWithStatus(
  listing: MarketplaceListing,
  nextStatus: ListingStatus,
): MarketplaceListingInput {
  return {
    slug: listing.slug,
    title: listing.title,
    summary: listing.summary || undefined,
    description: listing.description,
    listingType: listing.listingType,
    category: listing.category,
    priceGrains: listing.priceGrains,
    acceptedRails: listing.acceptedRails,
    status: nextStatus,
    stock: listing.stock,
    condition: listing.condition,
    location: listing.location,
    turnaround: listing.turnaround,
    images: listing.images,
    shippingZones: listing.shippingZones,
    deliverables: listing.deliverables,
    requirements: listing.requirements,
    specs: listing.specs,
    xslAddress: null,
    ecashMints: listing.ecashMints,
    tags: listing.tags,
    stallId: listing.stallId,
    publishedAt: listing.publishedAt,
  };
}

export const MerchantDashboardPage: React.FC<{
  onNavigate: (path: string) => void;
}> = ({ onNavigate }) => {
  const {
    pubkey,
    npub,
    mode,
    httpSessionVerifiedForActivePubkey,
    sessionLoading,
    sessionError,
    openAuthModal,
    establishHttpSession,
  } = useAuth();
  const {
    moderationPolicy,
    orders,
    mySubmissions,
    mySubmissionsLoading,
    refreshMySubmissions,
    getStall,
    getListingsByMerchant,
    getMerchantReputation,
    publishListing,
    deleteListing,
  } = useMarketplace();
  const profile = useProfile(pubkey);

  const [statusFilter, setStatusFilter] = useState<DashboardFilter>('all');
  const [stallModalOpen, setStallModalOpen] = useState(false);
  const [editorModalOpen, setEditorModalOpen] = useState(false);
  const [editingListing, setEditingListing] = useState<MarketplaceListing | null>(null);

  const [busyListingAddr, setBusyListingAddr] = useState<string | null>(null);
  const [confirmDeleteAddr, setConfirmDeleteAddr] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'olive' | 'gold' | 'rust';
    text: string;
  } | null>(null);

  usePageSeo({
    title: 'Sell on Scruple Marketplace — List Products & Services',
    description:
      'Create your storefront and list physical goods, digital downloads, or fixed-price services paid directly in Scruple eCash or on-chain XSL.',
    canonicalPath: sellPath(),
    robots: 'index, follow',
    ogType: 'website',
    jsonLd: null,
  });

  const goLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  const publicStall = useMemo(() => (pubkey ? getStall(pubkey) : null), [pubkey, getStall]);
  const stallSubmission = useMemo(() => {
    for (const sub of mySubmissions) {
      if (sub.kind === NOSTR_KINDS.MERCHANT_STALL) {
        const parsed = sub.parsedStall ?? parseStallEvent(sub.event);
        if (parsed) {
          return {
            stall: parsed,
            moderationStatus: sub.moderationStatus,
            moderationReason: sub.moderationReason,
          };
        }
      }
    }
    return null;
  }, [mySubmissions]);

  const myStall = useMemo(() => {
    if (stallSubmission && (!publicStall || stallSubmission.stall.createdAt >= publicStall.createdAt)) {
      return stallSubmission.stall;
    }
    return publicStall;
  }, [publicStall, stallSubmission]);

  const publicListings = useMemo(
    () => (pubkey ? getListingsByMerchant(pubkey) : []),
    [pubkey, getListingsByMerchant],
  );

  // Merge authoritative moderation submissions (/api/submissions/mine) with live public listings
  const mergedListings = useMemo<MergedMerchantListing[]>(() => {
    const byAddr = new Map<string, MergedMerchantListing>();

    for (const listing of publicListings) {
      byAddr.set(listing.addressTag, {
        listing,
        moderationStatus: 'approved',
        moderationReason: '',
        moderatedAt: null,
      });
    }

    for (const sub of mySubmissions) {
      if (sub.kind !== NOSTR_KINDS.LISTING) continue;
      const parsed = sub.parsedListing ?? parseListingEvent(sub.event);
      if (!parsed) continue;
      const existing = byAddr.get(parsed.addressTag);
      if (
        !existing ||
        sub.eventId === existing.listing.id ||
        parsed.createdAt >= existing.listing.createdAt
      ) {
        byAddr.set(parsed.addressTag, {
          listing: parsed,
          moderationStatus: sub.moderationStatus,
          moderationReason: sub.moderationReason || '',
          moderatedAt: sub.moderatedAt ?? null,
        });
      }
    }

    return Array.from(byAddr.values()).sort((a, b) => {
      if (b.listing.createdAt !== a.listing.createdAt) {
        return b.listing.createdAt - a.listing.createdAt;
      }
      return b.listing.publishedAt - a.listing.publishedAt;
    });
  }, [publicListings, mySubmissions]);

  const myReputation = useMemo(
    () => (pubkey ? getMerchantReputation(pubkey) : null),
    [pubkey, getMerchantReputation],
  );

  const pendingSellerOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.viewerRole === 'merchant' &&
          o.allowedActions.some((a) => SELLER_PRIMARY_ACTIONS.has(a)),
      ).length,
    [orders],
  );

  const counts = useMemo(() => {
    let liveActive = 0;
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    let removed = 0;
    let pausedOrSold = 0;

    for (const item of mergedListings) {
      if (item.moderationStatus === 'pending') pending += 1;
      else if (item.moderationStatus === 'rejected') rejected += 1;
      else if (item.moderationStatus === 'removed') removed += 1;
      else {
        approved += 1;
        if (item.listing.status === 'active') liveActive += 1;
        else pausedOrSold += 1;
      }
    }
    return { liveActive, approved, pending, rejected, removed, pausedOrSold };
  }, [mergedListings]);

  const visibleListings = useMemo(() => {
    switch (statusFilter) {
      case 'all':
        return mergedListings;
      case 'approved':
        return mergedListings.filter((i) => i.moderationStatus === 'approved');
      case 'pending':
        return mergedListings.filter((i) => i.moderationStatus === 'pending');
      case 'rejected':
        return mergedListings.filter((i) => i.moderationStatus === 'rejected');
      case 'removed':
        return mergedListings.filter((i) => i.moderationStatus === 'removed');
      case 'paused_sold':
        return mergedListings.filter(
          (i) => i.moderationStatus === 'approved' && i.listing.status !== 'active',
        );
    }
  }, [mergedListings, statusFilter]);

  if (!pubkey) {
    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            headingAs="h1"
            eyebrow="04 · SELLER DASHBOARD"
            title="Open your Scruple storefront"
            description="Sign in to set up your storefront and list physical goods, digital products, or fixed-price services paid directly in Scruple eCash or on-chain XSL."
            actionLabel="SIGN IN →"
            onAction={openAuthModal}
          />
        </div>
      </section>
    );
  }

  const displayName = myStall?.name?.trim() || getDisplayName(pubkey, profile);
  const needsSessionSync =
    !httpSessionVerifiedForActivePubkey && (mode !== 'local' || Boolean(sessionError));

  const handleCreateNew = () => {
    setEditingListing(null);
    setEditorModalOpen(true);
  };

  const handleEdit = (listing: MarketplaceListing) => {
    setEditingListing(listing);
    setEditorModalOpen(true);
  };

  const handleSyncModerationStatus = async () => {
    const session = await establishHttpSession();
    if (session?.authenticated) {
      await refreshMySubmissions();
    }
  };

  const handleStatusChange = async (
    listing: MarketplaceListing,
    nextStatus: ListingStatus,
  ) => {
    setBusyListingAddr(listing.addressTag);
    setConfirmDeleteAddr(null);
    setFeedback(null);
    try {
      const result = await publishListing(listingToInputWithStatus(listing, nextStatus));
      if (result.pendingModeration) {
        setFeedback({
          tone: 'gold',
          text: `Submitted for moderation review — "${listing.title}" will appear live once approved.`,
        });
      } else {
        setFeedback({
          tone: 'olive',
          text: `Updated "${listing.title}" status to ${nextStatus.toUpperCase()}.`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'rust',
        text: err instanceof Error ? err.message : 'Failed to update listing status.',
      });
    } finally {
      setBusyListingAddr(null);
    }
  };

  const handleConfirmDelete = async (listing: MarketplaceListing) => {
    setBusyListingAddr(listing.addressTag);
    setFeedback(null);
    try {
      await deleteListing(listing, 'Listing removed from merchant dashboard');
      setConfirmDeleteAddr(null);
      setFeedback({
        tone: 'olive',
        text: `Deleted "${listing.title}" from your storefront.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'rust',
        text: err instanceof Error ? err.message : 'Failed to delete listing.',
      });
    } finally {
      setBusyListingAddr(null);
    }
  };

  return (
    <section className="page-section">
      <div className="container">
        {/* Masthead */}
        <div className="sell-dashboard-head">
          <div>
            <div className="eyebrow">04 · MERCHANT DASHBOARD</div>
            <h1
              className="display"
              style={{
                fontSize: 'clamp(2rem, 4vw, 3.1rem)',
                marginTop: '0.45rem',
                color: 'var(--ink)',
              }}
            >
              Merchant <em>Studio</em>
            </h1>
            <p className="muted" style={{ marginTop: '0.35rem', fontSize: '0.94rem' }}>
              Signed in as <strong>{displayName}</strong>{' '}
              {npub && <code className="inline-code">{truncateMiddle(npub, 12, 8)}</code>}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setStallModalOpen(true)}
            >
              CONFIGURE STOREFRONT
            </button>
            <a
              href={merchantPath(pubkey)}
              className="btn btn-sm btn-subtle"
              onClick={(e) => goLink(e, merchantPath(pubkey))}
            >
              VIEW PUBLIC STOREFRONT ↗
            </a>
            <button type="button" className="btn btn-sm" onClick={handleCreateNew}>
              NEW LISTING +
            </button>
          </div>
        </div>

        {/* Editorial Pre-Moderation Notice */}
        {moderationPolicy.listingsRequireApproval && (
          <div className="callout callout-gold sell-moderation-notice" role="note">
            <div>
              <span className="mono-micro" style={{ color: 'var(--gold)', display: 'block', marginBottom: '0.18rem' }}>
                CURATED MARKETPLACE · PRE-MODERATION QUEUE ACTIVE
              </span>
              <span>
                All new listings and edits enter the moderation queue before appearing in the public
                catalog.
              </span>
            </div>
            {httpSessionVerifiedForActivePubkey && (
              <button
                type="button"
                className="btn btn-xs btn-subtle"
                disabled={mySubmissionsLoading}
                onClick={() => void refreshMySubmissions()}
              >
                {mySubmissionsLoading ? 'SYNCING…' : 'REFRESH STATUS ↻'}
              </button>
            )}
          </div>
        )}

        {/* One-Click Account Verification Bar */}
        {needsSessionSync && (
          <div className="sell-session-sync-bar panel" role="region" aria-label="Verify account">
            <div style={{ minWidth: 0 }}>
              <div className="mono-micro" style={{ color: 'var(--rust)' }}>
                ACCOUNT VERIFICATION NEEDED
              </div>
              <div style={{ fontSize: '0.88rem', color: 'var(--ink-2)', marginTop: '0.18rem' }}>
                Verify your account once to view pending submissions, approval status, and
                moderator feedback.
              </div>
              {sessionError && (
                <div className="field-error" style={{ marginTop: '0.3rem' }}>
                  {sessionError}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={sessionLoading}
              onClick={() => void handleSyncModerationStatus()}
            >
              {sessionLoading ? 'VERIFYING…' : 'VERIFY ACCOUNT →'}
            </button>
          </div>
        )}

        {/* Inline Status Banner */}
        {feedback && (
          <div
            className={`callout${
              feedback.tone === 'olive'
                ? ' callout-olive'
                : feedback.tone === 'gold'
                  ? ' callout-gold'
                  : ''
            }`}
            style={{
              marginBottom: '1.25rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
            }}
            role="status"
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setFeedback(null)}
            >
              DISMISS
            </button>
          </div>
        )}

        {/* 4-Column Merchant Stats Grid */}
        <div className="sell-stats-grid">
          <div className="mkt-ledger-cell">
            <span className="mkt-ledger-label">APPROVED · LIVE LISTINGS</span>
            <span className="mkt-ledger-val">{formatCount(counts.liveActive)}</span>
            <span className="mkt-ledger-sub">
              {counts.pending} PENDING · {counts.rejected} REJECTED · {counts.pausedOrSold} PAUSED/SOLD
            </span>
          </div>
          <div className="mkt-ledger-cell">
            <span className="mkt-ledger-label">VERIFIED PURCHASES</span>
            <span className="mkt-ledger-val">
              {formatCount(myReputation?.verifiedOrderCount ?? 0)}
            </span>
            <span className="mkt-ledger-sub">CONFIRMED BY BUYER &amp; SELLER</span>
          </div>
          <div className="mkt-ledger-cell">
            <span className="mkt-ledger-label">STOREFRONT RATING</span>
            <span
              className="mkt-ledger-val"
              style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}
            >
              <span>
                {myReputation && myReputation.totalReviews > 0
                  ? myReputation.averageRating.toFixed(1)
                  : '—'}
              </span>
              {myReputation && myReputation.totalReviews > 0 && (
                <StarRating rating={myReputation.averageRating} size="sm" />
              )}
            </span>
            <span className="mkt-ledger-sub">
              {formatCount(myReputation?.totalReviews ?? 0)} CUSTOMER REVIEWS
            </span>
          </div>
          <div className="mkt-ledger-cell">
            <span className="mkt-ledger-label">SELLER ORDERS NEEDING ACTION</span>
            <span className="mkt-ledger-val">{formatCount(pendingSellerOrders)}</span>
            <span className="mkt-ledger-sub">
              <a
                href={ordersPath()}
                style={{
                  color: 'var(--rust)',
                  textDecoration: 'underline',
                }}
                onClick={(e) => goLink(e, ordersPath())}
              >
                OPEN YOUR ORDERS →
              </a>
            </span>
          </div>
        </div>

        {/* Stall Summary Card */}
        <div className="sell-stall-summary">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.9rem',
              minWidth: 0,
              flex: '1 1 320px',
            }}
          >
            <Avatar
              pubkey={pubkey}
              profile={profile}
              src={myStall?.avatarUrl}
              name={displayName}
              size={52}
            />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span className="mono-micro" style={{ color: 'var(--rust)' }}>
                  {myStall ? 'STOREFRONT CONFIGURED' : 'STOREFRONT NOT CONFIGURED YET'}
                </span>
                {stallSubmission && stallSubmission.moderationStatus !== 'approved' && (
                  <StatusBadge status={stallSubmission.moderationStatus} />
                )}
                {myStall && <RailBadges rails={myStall.acceptedRails} compact />}
              </div>
              <div
                style={{
                  fontFamily: 'var(--display)',
                  fontSize: '1.55rem',
                  lineHeight: 1.08,
                  color: 'var(--ink)',
                  marginTop: '0.18rem',
                }}
              >
                {displayName}
              </div>
              <div className="mono-micro muted" style={{ marginTop: '0.2rem' }}>
                {myStall ? (
                  <>
                    {myStall.acceptedRails.includes('xsl-ecash') &&
                    myStall.acceptedRails.includes('xsl-l1')
                      ? 'SCRUPLE ECASH & ON-CHAIN XSL'
                      : myStall.acceptedRails.includes('xsl-l1')
                        ? 'ON-CHAIN XSL (FRESH ADDRESS PER ORDER)'
                        : 'SCRUPLE ECASH'}
                    {myStall.acceptedRails.includes('xsl-ecash') && myStall.ecashMints.length > 0
                      ? ` · ${myStall.ecashMints.length} ACCEPTED ${myStall.ecashMints.length === 1 ? 'MINT' : 'MINTS'}`
                      : ''}
                    {myStall.location ? ` · ${myStall.location}` : ''}
                  </>
                ) : (
                  'Configure your storefront name, accepted payment methods, and policies.'
                )}
              </div>
              {stallSubmission?.moderationReason &&
                (stallSubmission.moderationStatus === 'rejected' ||
                  stallSubmission.moderationStatus === 'removed') && (
                  <div className="callout" style={{ marginTop: '0.6rem', padding: '0.55rem 0.75rem', fontSize: '0.86rem' }}>
                    <strong className="mono-micro" style={{ color: 'var(--rust)', marginRight: '0.4rem' }}>
                      MODERATION NOTE:
                    </strong>
                    {stallSubmission.moderationReason}
                  </div>
                )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              onClick={() => setStallModalOpen(true)}
            >
              {myStall ? 'EDIT STOREFRONT' : 'SET UP STOREFRONT →'}
            </button>
            <a
              href={merchantPath(pubkey)}
              className="btn btn-xs btn-ghost"
              onClick={(e) => goLink(e, merchantPath(pubkey))}
            >
              PUBLIC STOREFRONT ↗
            </a>
          </div>
        </div>

        {/* Listings Management Ledger */}
        <div className="sec-head">
          <div className="sec-head-left">
            <span className="sec-index">INVENTORY</span>
            <h2 className="sec-title">
              Your <em>Listings</em> ({mergedListings.length})
            </h2>
          </div>
          <button type="button" className="btn btn-sm" onClick={handleCreateNew}>
            + NEW LISTING
          </button>
        </div>

        <div className="panel" style={{ marginBottom: '1rem' }}>
          <div className="segmented-tabs" role="tablist">
            {(
              [
                { id: 'all', label: `ALL (${mergedListings.length})` },
                { id: 'approved', label: `APPROVED · LIVE (${counts.approved})` },
                { id: 'pending', label: `PENDING REVIEW (${counts.pending})` },
                { id: 'rejected', label: `REJECTED (${counts.rejected})` },
                ...(counts.removed > 0
                  ? [{ id: 'removed' as const, label: `REMOVED (${counts.removed})` }]
                  : []),
                { id: 'paused_sold', label: `PAUSED / SOLD (${counts.pausedOrSold})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={statusFilter === t.id}
                className={`segmented-tab${statusFilter === t.id ? ' active' : ''}`}
                onClick={() => setStatusFilter(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {visibleListings.length === 0 ? (
          <EmptyState
            eyebrow={mergedListings.length === 0 ? 'NO LISTINGS YET' : 'NO MATCHING ITEMS'}
            title={
              mergedListings.length === 0
                ? 'Publish your first Scruple listing'
                : 'No listings in this view'
            }
            description={
              mergedListings.length === 0
                ? 'Use a Quick Template for physical products, code reviews, website builds, or app builds and start accepting direct Scruple payments.'
                : 'Switch tabs to inspect your other submissions or create a new listing.'
            }
            actionLabel={mergedListings.length === 0 ? 'CREATE FIRST LISTING +' : 'SHOW ALL LISTINGS'}
            onAction={
              mergedListings.length === 0
                ? handleCreateNew
                : () => setStatusFilter('all')
            }
          />
        ) : (
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>LISTING</th>
                  <th>PRICE &amp; RAILS</th>
                  <th>MODERATION</th>
                  <th>CATALOG STATUS</th>
                  <th className="num">ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {visibleListings.map((item) => {
                  const { listing, moderationStatus, moderationReason } = item;
                  const isBusy = busyListingAddr === listing.addressTag;
                  const confirmingDelete = confirmDeleteAddr === listing.addressTag;
                  const categoryName =
                    getCategoryBySlug(listing.category)?.name ?? listing.category;
                  const href = listingPath(listing.pubkey, listing.slug);
                  const isPubliclyApproved = moderationStatus === 'approved';
                  const isRejectedOrRemoved =
                    moderationStatus === 'rejected' || moderationStatus === 'removed';

                  return (
                    <tr key={listing.addressTag} style={isBusy ? { opacity: 0.6 } : undefined}>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', minWidth: '240px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                            <div
                              style={{
                                width: 58,
                                height: 38,
                                border: '1px solid var(--line-strong)',
                                background: 'var(--paper-lo)',
                                flexShrink: 0,
                                overflow: 'hidden',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {listing.images[0] ? (
                                <img
                                  src={listing.images[0]}
                                  alt={listing.title}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                              ) : (
                                <span
                                  className="glyph"
                                  style={{ color: 'var(--rust)', fontSize: '1.1rem' }}
                                >
                                  {SCRUPLE_SYMBOL}
                                </span>
                              )}
                            </div>

                            <div style={{ minWidth: 0 }}>
                              {isPubliclyApproved ? (
                                <a
                                  href={href}
                                  style={{
                                    fontWeight: 600,
                                    color: 'var(--ink)',
                                    textDecoration: 'none',
                                    display: 'block',
                                  }}
                                  onClick={(e) => {
                                    if (
                                      e.metaKey ||
                                      e.ctrlKey ||
                                      e.shiftKey ||
                                      e.altKey ||
                                      e.button !== 0
                                    )
                                      return;
                                    e.preventDefault();
                                    onNavigate(href);
                                  }}
                                >
                                  {listing.title}
                                </a>
                              ) : (
                                <span
                                  style={{
                                    fontWeight: 600,
                                    color: 'var(--ink)',
                                    display: 'block',
                                  }}
                                >
                                  {listing.title}
                                </span>
                              )}
                              <div className="mono-micro muted" style={{ marginTop: '0.16rem' }}>
                                {listing.listingType.toUpperCase()} · {categoryName} · UPDATED{' '}
                                {formatRelativeTime(listing.createdAt).toUpperCase()}
                              </div>
                            </div>
                          </div>

                          {isRejectedOrRemoved && (
                            <div className="sell-rejection-callout" role="note">
                              <span className="mono-micro" style={{ color: 'var(--rust)' }}>
                                {moderationStatus === 'rejected'
                                  ? 'REJECTION REASON:'
                                  : 'REMOVAL REASON:'}
                              </span>{' '}
                              <span>
                                {moderationReason ||
                                  'No specific reason provided by the moderator.'}
                              </span>
                            </div>
                          )}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                          <ScrupleAmount grains={listing.priceGrains} size="sm" />
                          <RailBadges rails={listing.acceptedRails} compact />
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.28rem', alignItems: 'flex-start' }}>
                          <StatusBadge status={moderationStatus} />
                          {moderationStatus === 'pending' && (
                            <span className="mono-micro muted">HIDDEN UNTIL APPROVED</span>
                          )}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.28rem', alignItems: 'flex-start' }}>
                          <StatusBadge status={listing.status} />
                          <span className="mono-micro muted">
                            {listing.listingType === 'physical'
                              ? listing.stock === null
                                ? 'OPEN STOCK'
                                : `${listing.stock} IN STOCK`
                              : listing.turnaround || 'FIXED SCOPE'}
                          </span>
                        </div>
                      </td>

                      <td className="num">
                        {confirmingDelete ? (
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.35rem',
                              flexWrap: 'wrap',
                              justifyContent: 'flex-end',
                            }}
                          >
                            <button
                              type="button"
                              className="btn btn-xs btn-rust-outline"
                              disabled={isBusy}
                              onClick={() => void handleConfirmDelete(listing)}
                            >
                              {isBusy ? 'DELETING…' : 'CONFIRM DELETE'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteAddr(null)}
                            >
                              CANCEL
                            </button>
                          </div>
                        ) : (
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.35rem',
                              flexWrap: 'wrap',
                              justifyContent: 'flex-end',
                            }}
                          >
                            {isRejectedOrRemoved ? (
                              <button
                                type="button"
                                className="btn btn-xs"
                                disabled={isBusy}
                                onClick={() => handleEdit(listing)}
                              >
                                EDIT &amp; RESUBMIT
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-xs btn-subtle"
                                disabled={isBusy}
                                onClick={() => handleEdit(listing)}
                              >
                                EDIT
                              </button>
                            )}

                            {isPubliclyApproved &&
                              (listing.status === 'active' ? (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-ghost"
                                  disabled={isBusy}
                                  onClick={() => void handleStatusChange(listing, 'paused')}
                                >
                                  PAUSE
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-olive"
                                  disabled={isBusy}
                                  onClick={() => void handleStatusChange(listing, 'active')}
                                >
                                  ACTIVATE
                                </button>
                              ))}

                            {isPubliclyApproved && listing.status !== 'sold' && (
                              <button
                                type="button"
                                className="btn btn-xs btn-ghost"
                                disabled={isBusy}
                                onClick={() => void handleStatusChange(listing, 'sold')}
                              >
                                MARK SOLD
                              </button>
                            )}

                            <button
                              type="button"
                              className="btn btn-xs btn-rust-outline"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteAddr(listing.addressTag)}
                            >
                              DELETE
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Modals */}
        <StallSettingsModal
          open={stallModalOpen}
          onClose={() => setStallModalOpen(false)}
          initialStall={myStall}
          onSaved={(saved) =>
            setFeedback({
              tone: moderationPolicy.stallsRequireApproval ? 'gold' : 'olive',
              text: moderationPolicy.stallsRequireApproval
                ? `Storefront "${saved.name}" submitted for moderation review — updates will appear live once approved.`
                : `Storefront "${saved.name}" saved and published.`,
            })
          }
        />

        <ListingEditorModal
          open={editorModalOpen}
          onClose={() => {
            setEditorModalOpen(false);
            setEditingListing(null);
          }}
          initialListing={editingListing}
          defaultStall={myStall}
          onSaved={(result) =>
            setFeedback(
              result.pendingModeration
                ? {
                    tone: 'gold',
                    text: `Submitted for moderation review — your listing "${result.listing.title}" will appear live once approved.`,
                  }
                : {
                    tone: 'olive',
                    text: editingListing
                      ? `Saved updates to "${result.listing.title}".`
                      : `Published new listing "${result.listing.title}".`,
                  },
            )
          }
        />
      </div>
    </section>
  );
};
