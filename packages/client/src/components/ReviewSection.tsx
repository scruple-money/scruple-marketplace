import React, { useMemo, useState } from 'react';
import {
  isReviewVerified,
  normalizePubkey,
  type ListingType,
  type MarketplaceReview,
  type ReviewStarRating,
} from '@scruple-marketplace/shared';
import { formatExactTimestamp, formatRelativeTime } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { listingPath, merchantPath } from '../lib/routes';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useHydrateProfiles, useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { ContentRenderer } from './ContentRenderer';
import { EmptyState } from './EmptyState';
import { ReviewModal } from './ReviewModal';
import { StarRating } from './StarRating';
import { StatusBadge } from './StatusBadge';

export interface ReviewSectionProps {
  merchantPubkey: string;
  listingAddress?: string;
  listingTitle?: string;
  defaultListingType?: ListingType;
  onNavigate: (path: string) => void;
}

const STAR_LEVELS: readonly ReviewStarRating[] = [5, 4, 3, 2, 1];

function formatTagLabel(tag: string): string {
  return tag
    .split('-')
    .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
    .join(' ');
}

const ReviewItemCard: React.FC<{
  review: MarketplaceReview;
  isVerified: boolean;
  isMerchantViewer: boolean;
  showListingLink: boolean;
  onNavigate: (path: string) => void;
}> = ({ review, isVerified, isMerchantViewer, showListingLink, onNavigate }) => {
  const { getReviewReplies, getListingByAddress, publishReviewReply, getStall } =
    useMarketplace();

  const reviewerProfile = useProfile(review.pubkey);
  const merchantProfile = useProfile(review.merchantPubkey);
  const merchantStall = getStall(review.merchantPubkey);

  const reviewerName = getDisplayName(review.pubkey, reviewerProfile);
  const merchantName =
    merchantStall?.name?.trim() || getDisplayName(review.merchantPubkey, merchantProfile);

  const replies = getReviewReplies(review.id).filter(
    (rep) => rep.pubkey === review.merchantPubkey,
  );
  const latestReply = replies[replies.length - 1] ?? null;

  const linkedListing =
    showListingLink && review.listingAddress
      ? getListingByAddress(review.listingAddress)
      : null;

  const [composerOpen, setComposerOpen] = useState(false);
  const [replyText, setReplyText] = useState(latestReply?.content ?? '');
  const [savingReply, setSavingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const handleOpenReply = () => {
    setReplyText(latestReply?.content ?? '');
    setReplyError(null);
    setComposerOpen(true);
  };

  const handleSubmitReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed) {
      setReplyError('Reply text cannot be empty.');
      return;
    }
    setSavingReply(true);
    setReplyError(null);
    try {
      await publishReviewReply({
        reviewEventId: review.id,
        reviewerPubkey: review.pubkey,
        listingAddress: review.listingAddress,
        content: trimmed,
      });
      setComposerOpen(false);
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : 'Failed to publish merchant reply.');
    } finally {
      setSavingReply(false);
    }
  };

  return (
    <article
      className={`review-card${review.kindType === 'dispute' ? ' review-card--dispute' : ''}`}
    >
      <div className="review-card-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.68rem', minWidth: 0 }}>
          <Avatar pubkey={review.pubkey} profile={reviewerProfile} name={reviewerName} size={34} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <a
                href={merchantPath(review.pubkey)}
                style={{ fontWeight: 600, textDecoration: 'none', color: 'var(--ink)' }}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  onNavigate(merchantPath(review.pubkey));
                }}
              >
                {reviewerName}
              </a>
              <span
                className="mono-micro muted"
                title={formatExactTimestamp(review.createdAt)}
              >
                {formatRelativeTime(review.createdAt)}
              </span>
            </div>

            {linkedListing && (
              <div className="mono-micro" style={{ marginTop: '0.18rem' }}>
                <span className="muted">ON LISTING: </span>
                <a
                  href={listingPath(linkedListing.pubkey, linkedListing.slug)}
                  style={{ color: 'var(--rust)', textDecoration: 'none' }}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    onNavigate(listingPath(linkedListing.pubkey, linkedListing.slug));
                  }}
                >
                  {linkedListing.title}
                </a>
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <StarRating rating={review.rating} size="sm" showNumeric />
          {isVerified && (
            <span className="badge badge-olive" title="Backed by mutual kind: 30403 completion receipts">
              VERIFIED PURCHASE ✓
            </span>
          )}
          {review.kindType === 'dispute' && <StatusBadge status="dispute" />}
        </div>
      </div>

      {review.content.trim() ? (
        <ContentRenderer content={review.content} onNavigate={onNavigate} />
      ) : (
        <p className="muted" style={{ fontStyle: 'italic', fontSize: '0.9rem' }}>
          Rating submitted without additional commentary.
        </p>
      )}

      {review.tags.length > 0 && (
        <div className="review-tags">
          {review.tags.map((tag) => (
            <span key={tag} className="badge badge-neutral">
              {formatTagLabel(tag)}
            </span>
          ))}
        </div>
      )}

      {latestReply && !composerOpen && (
        <div className="review-reply-box">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              marginBottom: '0.4rem',
              flexWrap: 'wrap',
            }}
          >
            <span className="mono-micro" style={{ color: 'var(--olive)' }}>
              MERCHANT REPLY · {merchantName}
            </span>
            <span
              className="mono-micro muted"
              title={formatExactTimestamp(latestReply.createdAt)}
            >
              {formatRelativeTime(latestReply.createdAt)}
            </span>
          </div>
          <ContentRenderer content={latestReply.content} onNavigate={onNavigate} />
        </div>
      )}

      {isMerchantViewer && !composerOpen && (
        <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-xs btn-subtle"
            onClick={handleOpenReply}
          >
            {latestReply ? 'EDIT MERCHANT REPLY' : 'REPLY AS MERCHANT'}
          </button>
        </div>
      )}

      {isMerchantViewer && composerOpen && (
        <form
          onSubmit={(e) => void handleSubmitReply(e)}
          className="review-reply-box"
          style={{ marginTop: '0.85rem' }}
        >
          <label htmlFor={`reply-${review.id}`} className="field-label">
            PUBLIC MERCHANT RESPONSE (KIND 30405)
          </label>
          <textarea
            id={`reply-${review.id}`}
            className="textarea"
            rows={3}
            maxLength={2000}
            style={{ minHeight: '84px' }}
            placeholder="Write a concise, constructive public response to this buyer review…"
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
          />
          {replyError && <div className="field-error">{replyError}</div>}
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '0.5rem',
              marginTop: '0.6rem',
            }}
          >
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setComposerOpen(false)}
              disabled={savingReply}
            >
              CANCEL
            </button>
            <button type="submit" className="btn btn-xs" disabled={savingReply}>
              {savingReply ? 'PUBLISHING…' : 'PUBLISH REPLY →'}
            </button>
          </div>
        </form>
      )}
    </article>
  );
};

export const ReviewSection: React.FC<ReviewSectionProps> = ({
  merchantPubkey,
  listingAddress,
  listingTitle,
  defaultListingType = 'physical',
  onNavigate,
}) => {
  const { pubkey: viewerPubkey } = useAuth();
  const {
    verifiedOrders,
    getListingReviews,
    getMerchantReviews,
    getListingReputation,
    getMerchantReputation,
    isOrderVerified,
  } = useMarketplace();

  const normMerchant = normalizePubkey(merchantPubkey) ?? merchantPubkey;
  const isMerchantViewer = Boolean(viewerPubkey && viewerPubkey === normMerchant);

  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const reviews = useMemo(
    () =>
      listingAddress
        ? getListingReviews(listingAddress)
        : getMerchantReviews(normMerchant),
    [listingAddress, normMerchant, getListingReviews, getMerchantReviews],
  );

  const reputation = useMemo(
    () =>
      listingAddress
        ? getListingReputation(listingAddress)
        : getMerchantReputation(normMerchant),
    [listingAddress, normMerchant, getListingReputation, getMerchantReputation],
  );

  const reviewerPubkeys = useMemo(() => reviews.map((r) => r.pubkey), [reviews]);
  useHydrateProfiles(reviewerPubkeys);

  const checkReviewVerified = (review: MarketplaceReview): boolean => {
    if (!review.orderId) return false;
    return (
      isReviewVerified(review, verifiedOrders) &&
      isOrderVerified(review.orderId, review.listingAddress ?? undefined)
    );
  };

  const verifiedReviews = useMemo(
    () => reviews.filter((r) => checkReviewVerified(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reviews, verifiedOrders],
  );

  const visibleReviews = verifiedOnly ? verifiedReviews : reviews;

  return (
    <section style={{ marginTop: '2.25rem' }} aria-labelledby="reviews-section-heading">
      <div className="sec-head">
        <div className="sec-head-left">
          <span className="sec-index">REPUTATION</span>
          <h2 id="reviews-section-heading" className="sec-title">
            Reviews &amp; <em>Verification</em>
          </h2>
        </div>

        {!isMerchantViewer && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setModalOpen(true)}
          >
            WRITE A REVIEW ★
          </button>
        )}
      </div>

      {/* Reputation Summary Panel */}
      <div className="reputation-panel">
        <div className="reputation-score-box">
          <div className="reputation-big-num">
            {reputation.totalReviews > 0 ? reputation.averageRating.toFixed(1) : '—'}
          </div>
          <StarRating rating={reputation.averageRating} size="md" />
          <div className="mono-micro muted">
            {reputation.totalReviews} {reputation.totalReviews === 1 ? 'REVIEW' : 'REVIEWS'}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', justifyContent: 'center', marginTop: '0.25rem' }}>
            <span className="badge badge-olive">
              {reputation.verifiedOrderCount} VERIFIED{' '}
              {reputation.verifiedOrderCount === 1 ? 'ORDER' : 'ORDERS'}
            </span>
            {reputation.totalReviews > 0 && (
              <span className="badge badge-neutral">{reputation.positivePercent}% POSITIVE</span>
            )}
            {reputation.disputeCount > 0 && (
              <span className="badge badge-rust">
                {reputation.disputeCount}{' '}
                {reputation.disputeCount === 1 ? 'DISPUTE' : 'DISPUTES'}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '0.85rem' }}>
          <div className="rating-bars">
            {STAR_LEVELS.map((star) => {
              const count = reputation.starCounts[star];
              const pct =
                reputation.totalReviews > 0
                  ? Math.round((count / reputation.totalReviews) * 100)
                  : 0;
              return (
                <div key={star} className="rating-bar-row">
                  <span>{star} STAR</span>
                  <div className="rating-bar-track" aria-hidden="true">
                    <div className="rating-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span style={{ textAlign: 'right' }}>{count}</span>
                </div>
              );
            })}
          </div>

          {reputation.topTags.length > 0 && (
            <div>
              <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                TOP REVIEW SIGNALS
              </div>
              <div className="filter-pill-list">
                {reputation.topTags.map((t) => (
                  <span key={t.tag} className="badge badge-neutral">
                    {formatTagLabel(t.tag)} · {t.count}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Filter Toggle Bar */}
      <div
        className="panel"
        style={{
          marginBottom: '1rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
        }}
      >
        <div className="segmented-tabs" style={{ borderBottom: 'none' }}>
          <button
            type="button"
            className={`segmented-tab${!verifiedOnly ? ' active' : ''}`}
            onClick={() => setVerifiedOnly(false)}
          >
            ALL REVIEWS ({reviews.length})
          </button>
          <button
            type="button"
            className={`segmented-tab${verifiedOnly ? ' active' : ''}`}
            onClick={() => setVerifiedOnly(true)}
          >
            VERIFIED PURCHASES ONLY ({verifiedReviews.length})
          </button>
        </div>
        <div className="mono-micro muted" style={{ padding: '0.55rem 0.9rem' }}>
          MUTUAL KIND 30403 RECEIPTS UNLOCK VERIFICATION
        </div>
      </div>

      {/* Review List */}
      {visibleReviews.length === 0 ? (
        <EmptyState
          eyebrow={verifiedOnly ? 'FILTERED REVIEWS' : 'NO REVIEWS YET'}
          title={
            verifiedOnly
              ? 'No verified purchase reviews yet'
              : 'Be the first to review'
          }
          description={
            verifiedOnly
              ? 'Switch back to All Reviews, or publish mutual completion receipts on a completed order to verify your review.'
              : 'Reviews are cryptographically signed Nostr events (kind: 30404) tied directly to the reviewer key.'
          }
          actionLabel={
            verifiedOnly
              ? 'SHOW ALL REVIEWS'
              : !isMerchantViewer
                ? 'WRITE A REVIEW ★'
                : undefined
          }
          onAction={
            verifiedOnly
              ? () => setVerifiedOnly(false)
              : !isMerchantViewer
                ? () => setModalOpen(true)
                : undefined
          }
        />
      ) : (
        <div className="review-list">
          {visibleReviews.map((review) => (
            <ReviewItemCard
              key={review.id}
              review={review}
              isVerified={checkReviewVerified(review)}
              isMerchantViewer={isMerchantViewer}
              showListingLink={!listingAddress}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}

      <ReviewModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        merchantPubkey={normMerchant}
        listingAddress={listingAddress}
        listingTitle={listingTitle}
        defaultListingType={defaultListingType}
      />
    </section>
  );
};
