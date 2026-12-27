import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getCategoryBySlug,
  NOSTR_KINDS,
  parseListingEvent,
  parseReviewEvent,
  parseReviewReplyEvent,
  parseStallEvent,
  pubkeyToNpub,
  SCRUPLE_SYMBOL,
  truncateNpub,
  type AdminStatsDTO,
  type ModerationQueueItemDTO,
  type ModerationStatus,
} from '@scruple-marketplace/shared';
import {
  approveAdminEvent,
  blockAdminPubkey,
  fetchAdminEventDetail,
  fetchAdminQueue,
  rejectAdminEvent,
  removeAdminEvent,
  restoreAdminEvent,
  type AdminEventDetailResponse,
} from '../../lib/api-client';
import {
  copyToClipboard,
  formatCount,
  formatExactTimestamp,
  formatRelativeTime,
  truncateMiddle,
} from '../../lib/format';
import { getDisplayName } from '../../lib/profile-pool';
import { listingPath, merchantPath } from '../../lib/routes';
import { useHydrateProfiles, useProfile } from '../../state/useProfile';
import { Avatar } from '../Avatar';
import { ContentRenderer } from '../ContentRenderer';
import { EmptyState } from '../EmptyState';
import { RailBadges } from '../RailBadges';
import { ScrupleAmount } from '../ScrupleAmount';
import { StarRating } from '../StarRating';
import { StatusBadge } from '../StatusBadge';

export interface AdminQueueTabProps {
  stats: AdminStatsDTO | null;
  pubkeyFilterExternal?: string;
  onClearExternalPubkey?: () => void;
  onNavigate: (path: string) => void;
  onMutated: (feedback?: { tone: 'olive' | 'gold' | 'rust'; text: string }) => void;
}

type StatusFilterValue = ModerationStatus | 'all';
type KindFilterValue = 'all' | 30402 | 30017 | 30404 | 30405;
type InlineActionMode = 'reject' | 'remove' | 'restore' | 'ban' | 'approve_note' | null;

const PAGE_SIZE = 20;

const QUICK_REJECTION_REASONS: readonly string[] = [
  'Incomplete listing description or missing deliverables',
  'Prohibited item or violates marketplace guidelines',
  'Invalid or unclear Scruple settlement details',
  'Duplicate or spam submission',
];

function kindLabel(kind: number): string {
  switch (kind) {
    case NOSTR_KINDS.LISTING:
      return 'LISTING';
    case NOSTR_KINDS.MERCHANT_STALL:
      return 'STALL';
    case NOSTR_KINDS.REVIEW:
      return 'REVIEW';
    case NOSTR_KINDS.REVIEW_REPLY:
      return 'REPLY';
    default:
      return `KIND ${kind}`;
  }
}

const QueueAuthorStrip: React.FC<{
  pubkey: string;
  createdAt: number;
  onNavigate: (path: string) => void;
}> = ({ pubkey, createdAt, onNavigate }) => {
  const profile = useProfile(pubkey);
  const [copied, setCopied] = useState(false);
  const displayName = getDisplayName(pubkey, profile);
  const hasNamedProfile = Boolean(profile?.displayName?.trim() || profile?.name?.trim());
  const npub = useMemo(() => {
    try {
      return pubkeyToNpub(pubkey);
    } catch {
      return pubkey;
    }
  }, [pubkey]);

  const handleCopy = async () => {
    if (await copyToClipboard(npub)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="admin-author-strip">
      <Avatar pubkey={pubkey} profile={profile} size={24} />
      <a
        href={merchantPath(pubkey)}
        className="admin-author-link"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          onNavigate(merchantPath(pubkey));
        }}
      >
        {displayName}
      </a>
      <button
        type="button"
        className="admin-copy-chip"
        title={`Copy ${npub}`}
        onClick={() => void handleCopy()}
      >
        {copied ? 'COPIED ✓' : hasNamedProfile ? truncateNpub(npub, 10, 6) : 'COPY NPUB'}
      </button>
      <span className="mono-micro muted" title={formatExactTimestamp(createdAt)}>
        · {formatRelativeTime(createdAt).toUpperCase()}
      </span>
    </div>
  );
};

interface QueueCardProps {
  item: ModerationQueueItemDTO;
  onNavigate: (path: string) => void;
  onActionDone: (feedback: { tone: 'olive' | 'gold' | 'rust'; text: string }) => Promise<void>;
}

const ModerationQueueCard: React.FC<QueueCardProps> = ({ item, onNavigate, onActionDone }) => {
  const listing = useMemo(
    () =>
      item.parsedListing ??
      (item.kind === NOSTR_KINDS.LISTING ? parseListingEvent(item.event) : null),
    [item],
  );
  const stall = useMemo(
    () =>
      item.parsedStall ??
      (item.kind === NOSTR_KINDS.MERCHANT_STALL ? parseStallEvent(item.event) : null),
    [item],
  );
  const review = useMemo(
    () =>
      item.parsedReview ??
      (item.kind === NOSTR_KINDS.REVIEW ? parseReviewEvent(item.event) : null),
    [item],
  );
  const reply = useMemo(
    () =>
      item.parsedReply ??
      (item.kind === NOSTR_KINDS.REVIEW_REPLY ? parseReviewReplyEvent(item.event) : null),
    [item],
  );

  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<AdminEventDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [actionMode, setActionMode] = useState<InlineActionMode>(null);
  const [reasonInput, setReasonInput] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<'approved' | 'pending'>('approved');
  const [banRemoveEvents, setBanRemoveEvents] = useState(true);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const title = listing
    ? listing.title
    : stall
      ? stall.name
      : review
        ? `${review.rating}★ ${review.kindType === 'dispute' ? 'Dispute Report' : 'Buyer Review'}`
        : reply
          ? 'Merchant Review Reply'
          : `Event ${truncateMiddle(item.eventId, 10, 8)}`;

  const categoryName = listing
    ? (getCategoryBySlug(listing.category)?.name ?? listing.category)
    : null;

  const coverImage = listing?.images[0] ?? stall?.bannerUrl ?? stall?.avatarUrl ?? null;

  const toggleExpand = async () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !detail && !detailLoading) {
      setDetailLoading(true);
      setDetailError(null);
      try {
        const res = await fetchAdminEventDetail(item.eventId);
        setDetail(res);
      } catch (err) {
        setDetailError(err instanceof Error ? err.message : 'Failed to load full event details.');
      } finally {
        setDetailLoading(false);
      }
    }
  };

  const openAction = (mode: InlineActionMode) => {
    setActionMode((prev) => (prev === mode ? null : mode));
    setReasonInput('');
    setActionError(null);
  };

  const handleQuickApprove = async (note?: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await approveAdminEvent(item.eventId, note);
      setActionMode(null);
      await onActionDone({
        tone: 'olive',
        text: `Approved & published "${title}" — now live on the marketplace relay.`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to approve event.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitInlineAction = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const trimmed = reasonInput.trim();

    if (
      (actionMode === 'reject' || actionMode === 'remove' || actionMode === 'ban') &&
      !trimmed
    ) {
      setActionError('A clear moderation reason is required.');
      return;
    }

    setBusy(true);
    try {
      if (actionMode === 'approve_note') {
        await approveAdminEvent(item.eventId, trimmed || undefined);
        setActionMode(null);
        await onActionDone({
          tone: 'olive',
          text: `Approved & published "${title}" — now live on the marketplace relay.`,
        });
      } else if (actionMode === 'reject') {
        await rejectAdminEvent(item.eventId, trimmed);
        setActionMode(null);
        await onActionDone({
          tone: 'gold',
          text: `Rejected "${title}". The merchant will see your feedback on their dashboard.`,
        });
      } else if (actionMode === 'remove') {
        await removeAdminEvent(item.eventId, trimmed);
        setActionMode(null);
        await onActionDone({
          tone: 'rust',
          text: `Removed "${title}" from the public catalog and search index.`,
        });
      } else if (actionMode === 'restore') {
        await restoreAdminEvent(item.eventId, {
          targetStatus: restoreTarget,
          reason: trimmed || undefined,
        });
        setActionMode(null);
        await onActionDone({
          tone: 'olive',
          text:
            restoreTarget === 'approved'
              ? `Restored "${title}" to APPROVED · LIVE.`
              : `Moved "${title}" back to PENDING REVIEW.`,
        });
      } else if (actionMode === 'ban') {
        const res = await blockAdminPubkey({
          pubkey: item.pubkey,
          reason: trimmed,
          removeEvents: banRemoveEvents,
        });
        setActionMode(null);
        await onActionDone({
          tone: 'rust',
          text: `Banned pubkey ${truncateNpub(item.pubkey, 10, 6)} (${res.removedEventsCount} public event(s) removed).`,
        });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Moderation action failed.');
    } finally {
      setBusy(false);
    }
  };

  const authorCounts = useMemo(() => {
    if (!detail) return null;
    const out = { pending: 0, approved: 0, rejected: 0, removed: 0 };
    for (const h of detail.authorHistory) {
      if (h.moderationStatus === 'pending') out.pending += 1;
      else if (h.moderationStatus === 'approved') out.approved += 1;
      else if (h.moderationStatus === 'rejected') out.rejected += 1;
      else if (h.moderationStatus === 'removed') out.removed += 1;
    }
    return out;
  }, [detail]);

  return (
    <article
      className={`admin-queue-card admin-queue-card--${item.moderationStatus}`}
      data-testid={`queue-card-${item.eventId}`}
    >
      <div className="admin-queue-card-top">
        {/* Cover Thumbnail */}
        <div className="admin-queue-thumb">
          {coverImage ? (
            <img src={coverImage} alt="" loading="lazy" referrerPolicy="no-referrer" />
          ) : (
            <span className="glyph" style={{ color: 'var(--rust)', fontSize: '1.65rem' }}>
              {SCRUPLE_SYMBOL}
            </span>
          )}
          {listing && listing.images.length > 1 && (
            <span className="admin-queue-thumb-count">{listing.images.length} IMG</span>
          )}
        </div>

        {/* Core Metadata & Pricing */}
        <div className="admin-queue-main">
          <div className="admin-queue-badges">
            <StatusBadge status={item.moderationStatus} />
            <span className="badge badge-neutral">{kindLabel(item.kind)}</span>
            {listing && (
              <>
                <span className="badge badge-neutral">{listing.listingType.toUpperCase()}</span>
                {categoryName && <span className="badge badge-neutral">{categoryName}</span>}
                <StatusBadge status={listing.status} showDot={false} />
              </>
            )}
            {review && <StarRating rating={review.rating} size="sm" />}
            {detail?.blocked && <span className="badge badge-rust">AUTHOR BANNED</span>}
          </div>

          <h3 className="admin-queue-title">{title}</h3>

          <QueueAuthorStrip
            pubkey={item.pubkey}
            createdAt={item.createdAt}
            onNavigate={onNavigate}
          />

          {listing?.summary && <p className="admin-queue-summary">{listing.summary}</p>}
          {stall?.tagline && <p className="admin-queue-summary">{stall.tagline}</p>}
          {review?.content && <p className="admin-queue-summary">{review.content}</p>}
          {reply?.content && <p className="admin-queue-summary">{reply.content}</p>}

          {item.moderationReason && (
            <div className="admin-reason-note">
              <span className="mono-micro" style={{ color: 'var(--rust)' }}>
                MODERATION NOTE:
              </span>{' '}
              <span>{item.moderationReason}</span>
              {item.moderatedAt && (
                <span className="mono-micro muted">
                  {' '}
                  · {formatRelativeTime(item.moderatedAt).toUpperCase()}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right Price / Rails Column */}
        <div className="admin-queue-aside">
          {listing && (
            <>
              <ScrupleAmount grains={listing.priceGrains} size="md" showGrains />
              <RailBadges rails={listing.acceptedRails} compact />
              <div className="mono-micro muted" style={{ marginTop: '0.25rem' }}>
                {listing.listingType === 'physical'
                  ? listing.stock === null
                    ? 'UNLIMITED STOCK'
                    : `${listing.stock} IN STOCK`
                  : listing.turnaround || 'FIXED SCOPE'}
              </div>
            </>
          )}
          {stall && <RailBadges rails={stall.acceptedRails} compact />}
          <button
            type="button"
            className="btn btn-xs btn-subtle"
            style={{ marginTop: 'auto' }}
            aria-expanded={expanded}
            onClick={() => void toggleExpand()}
          >
            {expanded ? 'HIDE DETAILS ▲' : 'INSPECT DETAILS ▼'}
          </button>
        </div>
      </div>

      {/* Expandable Full Inspection Drawer */}
      {expanded && (
        <div className="admin-queue-drawer">
          {detailLoading && (
            <div className="mono-micro muted" style={{ marginBottom: '0.75rem' }}>
              LOADING EVENT AUDIT &amp; AUTHOR HISTORY…
            </div>
          )}
          {detailError && (
            <div className="callout" style={{ marginBottom: '0.85rem' }}>
              {detailError}
            </div>
          )}

          {/* Listing Image Gallery */}
          {listing && listing.images.length > 0 && (
            <div className="admin-drawer-section">
              <div className="mono-micro muted" style={{ marginBottom: '0.5rem' }}>
                MEDIA GALLERY ({listing.images.length})
              </div>
              <div className="admin-image-strip">
                {listing.images.map((url, idx) => (
                  <a
                    key={`${url}-${idx}`}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="admin-image-tile"
                    title="Open full image"
                  >
                    <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Full Markdown Description */}
          {listing && (
            <div className="admin-drawer-section">
              <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                FULL DESCRIPTION (MARKDOWN)
              </div>
              <div className="admin-drawer-prose">
                <ContentRenderer content={listing.description} onNavigate={onNavigate} />
              </div>
            </div>
          )}

          {stall && (
            <div className="admin-drawer-section">
              <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                STOREFRONT DETAILS
              </div>
              {stall.description && (
                <div className="admin-drawer-prose" style={{ marginBottom: '0.75rem' }}>
                  <ContentRenderer content={stall.description} onNavigate={onNavigate} />
                </div>
              )}
              <dl className="ledger-dl">
                {stall.xslAddress && (
                  <div className="ledger-row">
                    <dt>L1 ADDRESS</dt>
                    <dd>{stall.xslAddress}</dd>
                  </div>
                )}
                {stall.ecashMints.length > 0 && (
                  <div className="ledger-row">
                    <dt>ECASH MINTS</dt>
                    <dd>{stall.ecashMints.join(', ')}</dd>
                  </div>
                )}
                {stall.location && (
                  <div className="ledger-row">
                    <dt>LOCATION</dt>
                    <dd>{stall.location}</dd>
                  </div>
                )}
                {stall.shippingPolicy && (
                  <div className="ledger-row">
                    <dt>SHIPPING POLICY</dt>
                    <dd>{stall.shippingPolicy}</dd>
                  </div>
                )}
                {stall.returnPolicy && (
                  <div className="ledger-row">
                    <dt>RETURN POLICY</dt>
                    <dd>{stall.returnPolicy}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {/* Structured Listing Metadata: Shipping Zones / Deliverables / Specs */}
          {listing && (
            <div className="admin-drawer-grid">
              {listing.listingType === 'physical' ? (
                <div className="admin-drawer-box">
                  <div className="mono-micro muted" style={{ marginBottom: '0.5rem' }}>
                    SHIPPING &amp; FULFILLMENT
                  </div>
                  <dl className="ledger-dl">
                    <div className="ledger-row">
                      <dt>CONDITION</dt>
                      <dd>{listing.condition ?? 'Not specified'}</dd>
                    </div>
                    <div className="ledger-row">
                      <dt>LOCATION</dt>
                      <dd>{listing.location ?? 'Not specified'}</dd>
                    </div>
                    <div className="ledger-row">
                      <dt>STOCK</dt>
                      <dd>{listing.stock === null ? 'Unlimited' : String(listing.stock)}</dd>
                    </div>
                  </dl>
                  {listing.shippingZones.length > 0 && (
                    <div style={{ marginTop: '0.75rem' }}>
                      <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                        SHIPPING ZONES ({listing.shippingZones.length})
                      </div>
                      {listing.shippingZones.map((z) => (
                        <div key={z.id} className="admin-mini-row">
                          <span>
                            <strong>{z.name}</strong>
                            {z.regions.length > 0 ? ` (${z.regions.join(', ')})` : ''}
                            {z.eta ? ` · ${z.eta}` : ''}
                          </span>
                          <ScrupleAmount grains={z.priceGrains} size="sm" />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="admin-drawer-box">
                  <div className="mono-micro muted" style={{ marginBottom: '0.5rem' }}>
                    DELIVERABLES &amp; REQUIREMENTS
                  </div>
                  {listing.turnaround && (
                    <div className="mono-micro" style={{ marginBottom: '0.5rem', color: 'var(--olive)' }}>
                      SLA: {listing.turnaround}
                    </div>
                  )}
                  {listing.deliverables.length > 0 ? (
                    <ul className="listing-deliverables-list">
                      {listing.deliverables.map((d, i) => (
                        <li key={`${d}-${i}`}>{d}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="muted" style={{ fontSize: '0.86rem' }}>
                      No deliverables checklist provided.
                    </div>
                  )}
                  {listing.requirements && (
                    <div style={{ marginTop: '0.75rem' }}>
                      <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                        BUYER REQUIREMENTS
                      </div>
                      <p style={{ fontSize: '0.88rem', color: 'var(--ink-2)' }}>
                        {listing.requirements}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <div className="admin-drawer-box">
                <div className="mono-micro muted" style={{ marginBottom: '0.5rem' }}>
                  EVENT &amp; SETTLEMENT METADATA
                </div>
                <dl className="ledger-dl">
                  <div className="ledger-row">
                    <dt>EVENT ID</dt>
                    <dd>{truncateMiddle(item.eventId, 14, 10)}</dd>
                  </div>
                  <div className="ledger-row">
                    <dt>SLUG (`d`)</dt>
                    <dd>{listing.slug}</dd>
                  </div>
                  {listing.xslAddress && (
                    <div className="ledger-row">
                      <dt>L1 OVERRIDE</dt>
                      <dd>{truncateMiddle(listing.xslAddress, 14, 10)}</dd>
                    </div>
                  )}
                  {listing.ecashMints.length > 0 && (
                    <div className="ledger-row">
                      <dt>MINT OVERRIDE</dt>
                      <dd>{listing.ecashMints.join(', ')}</dd>
                    </div>
                  )}
                  {listing.specs.map((s, idx) => (
                    <div key={`${s.label}-${idx}`} className="ledger-row">
                      <dt>{s.label}</dt>
                      <dd>{s.value}</dd>
                    </div>
                  ))}
                </dl>
                {listing.tags.length > 0 && (
                  <div className="listing-tags" style={{ marginTop: '0.65rem' }}>
                    {listing.tags.map((t) => (
                      <span key={t} className="badge badge-neutral">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {review && (
            <div className="admin-drawer-section">
              <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                BUYER REVIEW DETAILS (KIND 30404)
              </div>
              <div className="admin-drawer-box">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.55rem' }}>
                  <StarRating rating={review.rating} size="sm" showNumeric />
                  <span className="badge badge-neutral">{review.sentiment.toUpperCase()}</span>
                  <span className={`badge ${review.kindType === 'dispute' ? 'badge-rust' : 'badge-neutral'}`}>
                    {review.kindType.toUpperCase()}
                  </span>
                </div>
                {review.content && (
                  <p style={{ fontSize: '0.92rem', lineHeight: 1.55, color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
                    {review.content}
                  </p>
                )}
                <dl className="ledger-dl" style={{ marginTop: '0.65rem' }}>
                  <div className="ledger-row">
                    <dt>MERCHANT</dt>
                    <dd>{truncateNpub(review.merchantPubkey, 12, 8)}</dd>
                  </div>
                  {review.listingAddress && (
                    <div className="ledger-row">
                      <dt>LISTING</dt>
                      <dd>{review.listingAddress}</dd>
                    </div>
                  )}
                  {review.orderId && (
                    <div className="ledger-row">
                      <dt>ORDER ID</dt>
                      <dd>{review.orderId}</dd>
                    </div>
                  )}
                </dl>
                {review.tags.length > 0 && (
                  <div className="listing-tags" style={{ marginTop: '0.55rem' }}>
                    {review.tags.map((t) => (
                      <span key={t} className="badge badge-neutral">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {reply && (
            <div className="admin-drawer-section">
              <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                MERCHANT REVIEW REPLY (KIND 30405)
              </div>
              <div className="admin-drawer-box">
                <p style={{ fontSize: '0.92rem', lineHeight: 1.55, color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
                  {reply.content}
                </p>
                <dl className="ledger-dl" style={{ marginTop: '0.65rem' }}>
                  <div className="ledger-row">
                    <dt>REVIEW EVENT</dt>
                    <dd>{truncateMiddle(reply.reviewEventId, 14, 10)}</dd>
                  </div>
                  <div className="ledger-row">
                    <dt>REVIEWER</dt>
                    <dd>{truncateNpub(reply.reviewerPubkey, 12, 8)}</dd>
                  </div>
                </dl>
              </div>
            </div>
          )}

          {/* Author History & Per-Event Audit Trail */}
          {detail && (
            <div className="admin-drawer-grid" style={{ marginTop: '0.9rem' }}>
              <div className="admin-drawer-box">
                <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                  AUTHOR SUBMISSION HISTORY ({detail.authorHistory.length})
                </div>
                {authorCounts && (
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                    <span className="badge badge-olive">{authorCounts.approved} APPROVED</span>
                    <span className="badge badge-gold">{authorCounts.pending} PENDING</span>
                    <span className="badge badge-rust">{authorCounts.rejected} REJECTED</span>
                    {authorCounts.removed > 0 && (
                      <span className="badge badge-neutral">{authorCounts.removed} REMOVED</span>
                    )}
                  </div>
                )}
                <div className="mono-micro muted">
                  PUBKEY STATUS: {detail.blocked ? 'BANNED ON RELAY & BLOSSOM' : 'ACTIVE'}
                </div>
              </div>

              <div className="admin-drawer-box">
                <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                  EVENT AUDIT TRAIL ({detail.auditLog.length})
                </div>
                {detail.auditLog.length === 0 ? (
                  <div className="mono-micro muted">NO PRIOR MODERATION ACTIONS RECORDED</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {detail.auditLog.slice(0, 5).map((entry) => (
                      <div key={entry.id} className="admin-mini-row">
                        <span className="mono-micro">
                          <strong>{entry.action.toUpperCase()}</strong>
                          {entry.reason ? ` — ${entry.reason}` : ''}
                        </span>
                        <span className="mono-micro muted">
                          {formatRelativeTime(entry.createdAt).toUpperCase()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Action Bar */}
      <div className="admin-queue-actions">
        <div className="admin-queue-actions-left">
          {item.moderationStatus === 'pending' && (
            <>
              <button
                type="button"
                className="btn btn-xs btn-olive"
                disabled={busy}
                onClick={() => void handleQuickApprove()}
              >
                {busy && actionMode === null ? 'APPROVING…' : 'APPROVE & PUBLISH ✓'}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-subtle"
                disabled={busy}
                onClick={() => openAction('approve_note')}
              >
                APPROVE + NOTE
              </button>
              <button
                type="button"
                className="btn btn-xs btn-rust-outline"
                disabled={busy}
                onClick={() => openAction('reject')}
              >
                REJECT
              </button>
            </>
          )}

          {item.moderationStatus === 'approved' && (
            <>
              <button
                type="button"
                className="btn btn-xs btn-rust-outline"
                disabled={busy}
                onClick={() => openAction('remove')}
              >
                REMOVE
              </button>
              {listing && (
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => onNavigate(listingPath(listing.pubkey, listing.slug))}
                >
                  VIEW PUBLIC ↗
                </button>
              )}
            </>
          )}

          {(item.moderationStatus === 'rejected' || item.moderationStatus === 'removed') && (
            <button
              type="button"
              className="btn btn-xs btn-olive"
              disabled={busy}
              onClick={() => openAction('restore')}
            >
              RESTORE
            </button>
          )}
        </div>

        <div className="admin-queue-actions-right">
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            style={{ color: 'var(--rust)' }}
            disabled={busy}
            onClick={() => openAction('ban')}
          >
            BAN AUTHOR
          </button>
        </div>
      </div>

      {/* Collapsible Inline Action Composer */}
      {actionMode && (
        <form className="admin-inline-action" onSubmit={(e) => void handleSubmitInlineAction(e)}>
          <div className="mono-micro" style={{ color: 'var(--rust)', marginBottom: '0.45rem' }}>
            {actionMode === 'reject' && 'REJECT SUBMISSION · REASON SHOWN TO MERCHANT (REQUIRED)'}
            {actionMode === 'remove' && 'REMOVE PUBLISHED ITEM · REASON REQUIRED'}
            {actionMode === 'restore' && 'RESTORE EVENT TO CATALOG OR QUEUE'}
            {actionMode === 'ban' &&
              `BAN AUTHOR (${truncateNpub(item.pubkey, 10, 6)}) · BLOCKS RELAY & BLOSSOM`}
            {actionMode === 'approve_note' && 'APPROVE & PUBLISH WITH OPTIONAL AUDIT NOTE'}
          </div>

          {actionMode === 'reject' && (
            <div className="filter-pill-list" style={{ marginBottom: '0.55rem' }}>
              {QUICK_REJECTION_REASONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`filter-pill${reasonInput === preset ? ' active' : ''}`}
                  onClick={() => setReasonInput(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
          )}

          {actionMode === 'restore' && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.55rem' }}>
              <button
                type="button"
                className={`filter-pill${restoreTarget === 'approved' ? ' active' : ''}`}
                onClick={() => setRestoreTarget('approved')}
              >
                RESTORE TO APPROVED · LIVE
              </button>
              <button
                type="button"
                className={`filter-pill${restoreTarget === 'pending' ? ' active' : ''}`}
                onClick={() => setRestoreTarget('pending')}
              >
                RESTORE TO PENDING REVIEW
              </button>
            </div>
          )}

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input"
              style={{ flex: '1 1 280px', padding: '0.48rem 0.72rem', fontSize: '0.88rem' }}
              placeholder={
                actionMode === 'approve_note' || actionMode === 'restore'
                  ? 'Optional audit note…'
                  : 'Enter clear moderation reason…'
              }
              required={actionMode === 'reject' || actionMode === 'remove' || actionMode === 'ban'}
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
            />
            <button
              type="submit"
              className={`btn btn-xs${
                actionMode === 'approve_note' || actionMode === 'restore'
                  ? ' btn-olive'
                  : ' btn-rust-outline'
              }`}
              disabled={busy}
            >
              {busy
                ? 'APPLYING…'
                : actionMode === 'reject'
                  ? 'CONFIRM REJECT'
                  : actionMode === 'remove'
                    ? 'CONFIRM REMOVE'
                    : actionMode === 'restore'
                      ? 'CONFIRM RESTORE'
                      : actionMode === 'ban'
                        ? 'CONFIRM BAN AUTHOR'
                        : 'APPROVE & PUBLISH ✓'}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              disabled={busy}
              onClick={() => {
                setActionMode(null);
                setActionError(null);
              }}
            >
              CANCEL
            </button>
          </div>

          {actionMode === 'ban' && (
            <label className="checkbox-row" style={{ marginTop: '0.55rem', fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={banRemoveEvents}
                onChange={(e) => setBanRemoveEvents(e.target.checked)}
              />
              <span>Also remove all public events from this pubkey</span>
            </label>
          )}

          {actionError && <div className="field-error">{actionError}</div>}
        </form>
      )}
    </article>
  );
};

export const AdminQueueTab: React.FC<AdminQueueTabProps> = ({
  stats,
  pubkeyFilterExternal,
  onClearExternalPubkey,
  onNavigate,
  onMutated,
}) => {
  const [status, setStatus] = useState<StatusFilterValue>('pending');
  const [kind, setKind] = useState<KindFilterValue>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [offset, setOffset] = useState(0);

  const [items, setItems] = useState<ModerationQueueItemDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const authorPubkeys = useMemo(() => items.map((i) => i.pubkey), [items]);
  useHydrateProfiles(authorPubkeys);

  // If external merchant pubkey filter is set, show ALL statuses for that merchant so admin sees everything
  useEffect(() => {
    if (pubkeyFilterExternal) {
      setStatus('all');
      setOffset(0);
    }
  }, [pubkeyFilterExternal]);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminQueue({
        status,
        kind,
        pubkey: pubkeyFilterExternal || undefined,
        search: appliedSearch || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(Array.isArray(res.items) ? res.items : []);
      setTotal(typeof res.total === 'number' ? res.total : res.items.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch moderation queue.');
    } finally {
      setLoading(false);
    }
  }, [status, kind, pubkeyFilterExternal, appliedSearch, offset]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  };

  const handleActionDone = async (feedback: {
    tone: 'olive' | 'gold' | 'rust';
    text: string;
  }) => {
    onMutated(feedback);
    await loadQueue();
  };

  const statusPills: ReadonlyArray<{
    id: StatusFilterValue;
    label: string;
    count?: number;
  }> = [
    { id: 'pending', label: 'PENDING', count: stats?.counts.pending },
    { id: 'approved', label: 'APPROVED', count: stats?.counts.approved },
    { id: 'rejected', label: 'REJECTED', count: stats?.counts.rejected },
    { id: 'removed', label: 'REMOVED', count: stats?.counts.removed },
    { id: 'all', label: 'ALL' },
  ];

  const kindOptions: ReadonlyArray<{ id: KindFilterValue; label: string }> = [
    { id: 'all', label: 'ALL KINDS' },
    { id: 30402, label: 'LISTINGS' },
    { id: 30017, label: 'STALLS' },
    { id: 30404, label: 'REVIEWS' },
    { id: 30405, label: 'REPLIES' },
  ];

  return (
    <div className="admin-tab-body">
      {/* Filter Toolbar */}
      <div className="admin-filter-panel panel">
        <div className="admin-filter-row">
          <div className="filter-pill-list" role="group" aria-label="Filter by moderation status">
            {statusPills.map((pill) => (
              <button
                key={pill.id}
                type="button"
                className={`filter-pill${status === pill.id ? ' active' : ''}`}
                onClick={() => {
                  setStatus(pill.id);
                  setOffset(0);
                }}
              >
                {pill.label}
                {typeof pill.count === 'number' ? ` (${formatCount(pill.count)})` : ''}
              </button>
            ))}
          </div>

          <div className="filter-pill-list" role="group" aria-label="Filter by event kind">
            {kindOptions.map((opt) => (
              <button
                key={String(opt.id)}
                type="button"
                className={`filter-pill${kind === opt.id ? ' active' : ''}`}
                onClick={() => {
                  setKind(opt.id);
                  setOffset(0);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <form className="admin-search-row" onSubmit={handleSearchSubmit}>
          <input
            type="search"
            className="input"
            placeholder="Search title, summary, description, slug, or pubkey…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <button type="submit" className="btn btn-sm">
            SEARCH
          </button>
          {(appliedSearch || searchInput) && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
                setOffset(0);
              }}
            >
              CLEAR
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-subtle"
            disabled={loading}
            onClick={() => void loadQueue()}
          >
            {loading ? 'LOADING…' : 'REFRESH ↻'}
          </button>
        </form>

        {pubkeyFilterExternal && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.6rem',
              paddingTop: '0.6rem',
              borderTop: '1px dashed var(--line)',
            }}
          >
            <span className="mono-micro" style={{ color: 'var(--rust)' }}>
              FILTERED TO MERCHANT: {truncateNpub(pubkeyFilterExternal, 14, 10)}
            </span>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => onClearExternalPubkey?.()}
            >
              CLEAR MERCHANT FILTER ×
            </button>
          </div>
        )}
      </div>

      {/* Summary Meta */}
      <div className="admin-results-bar">
        <span className="mono-micro muted">
          SHOWING {items.length} OF {formatCount(total)} QUEUE ITEM(S)
        </span>
        {total > PAGE_SIZE && (
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
            >
              ← PREV
            </button>
            <span className="mono-micro muted">
              PAGE {Math.floor(offset / PAGE_SIZE) + 1} / {Math.ceil(total / PAGE_SIZE)}
            </span>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              disabled={offset + PAGE_SIZE >= total || loading}
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
            >
              NEXT →
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="callout" role="alert" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="panel" style={{ padding: '2rem', textAlign: 'center' }}>
          <span className="mono-micro muted">LOADING MODERATION QUEUE…</span>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          eyebrow={status === 'pending' ? 'QUEUE CLEAR' : 'NO MATCHING ITEMS'}
          title={
            status === 'pending'
              ? 'No items awaiting review'
              : 'No moderation entries match these filters'
          }
          description={
            status === 'pending'
              ? 'Every submitted listing, stall, and review has been processed. Switch status pills above to audit approved, rejected, or removed entries.'
              : 'Adjust the status, kind, or search query to inspect other events.'
          }
          actionLabel={status !== 'all' ? 'VIEW ALL STATUSES' : undefined}
          onAction={status !== 'all' ? () => setStatus('all') : undefined}
        />
      ) : (
        <div className="admin-queue-list">
          {items.map((item) => (
            <ModerationQueueCard
              key={item.eventId}
              item={item}
              onNavigate={onNavigate}
              onActionDone={handleActionDone}
            />
          ))}
        </div>
      )}
    </div>
  );
};
