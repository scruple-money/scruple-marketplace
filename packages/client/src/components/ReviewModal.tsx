import React, { useEffect, useMemo, useState } from 'react';
import {
  DIGITAL_SERVICE_REVIEW_TAGS,
  normalizePubkey,
  PHYSICAL_REVIEW_TAGS,
  sentimentFromRating,
  validateReviewInput,
  type ListingType,
  type ReviewKindType,
  type ReviewSentiment,
  type ReviewStarRating,
} from '@scruple-marketplace/shared';
import { getDisplayName } from '../lib/profile-pool';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { StarRating } from './StarRating';

export interface ReviewModalProps {
  open: boolean;
  onClose: () => void;
  merchantPubkey: string;
  listingAddress?: string;
  listingTitle?: string;
  orderId?: string;
  defaultListingType?: ListingType;
}

function formatTagLabel(tag: string): string {
  return tag
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

const SENTIMENT_OPTIONS: ReadonlyArray<{
  value: ReviewSentiment;
  label: string;
  defaultRating: ReviewStarRating;
  tone: 'olive' | 'gold' | 'rust';
}> = [
  { value: 'positive', label: 'Positive (4–5★)', defaultRating: 5, tone: 'olive' },
  { value: 'neutral', label: 'Neutral (3★)', defaultRating: 3, tone: 'gold' },
  { value: 'negative', label: 'Negative (1–2★)', defaultRating: 1, tone: 'rust' },
];

export const ReviewModal: React.FC<ReviewModalProps> = ({
  open,
  onClose,
  merchantPubkey,
  listingAddress,
  listingTitle,
  orderId,
  defaultListingType = 'physical',
}) => {
  const { pubkey: viewerPubkey, openAuthModal } = useAuth();
  const { orders, getStall, isOrderVerified, publishReview } = useMarketplace();

  const normMerchant = normalizePubkey(merchantPubkey) ?? merchantPubkey;
  const merchantProfile = useProfile(normMerchant);
  const stall = getStall(normMerchant);
  const merchantName = stall?.name?.trim() || getDisplayName(normMerchant, merchantProfile);
  const isSelf = Boolean(viewerPubkey && viewerPubkey === normMerchant);

  const [rating, setRating] = useState<ReviewStarRating>(5);
  const [kindType, setKindType] = useState<ReviewKindType>('review');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [linkedOrderId, setLinkedOrderId] = useState<string>(orderId ?? '');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const curatedTags = useMemo(
    () =>
      defaultListingType === 'physical'
        ? PHYSICAL_REVIEW_TAGS
        : DIGITAL_SERVICE_REVIEW_TAGS,
    [defaultListingType],
  );

  // User's own buyer orders for this merchant (preferring completed/fulfilled orders)
  const eligibleOrders = useMemo(() => {
    if (!viewerPubkey) return [];
    return orders
      .filter((o) => {
        if (o.viewerRole !== 'buyer') return false;
        if (o.merchantPubkey !== normMerchant) return false;
        if (listingAddress && o.listingAddress !== listingAddress) return false;
        return (
          o.status === 'completed' ||
          o.status === 'fulfilled' ||
          o.status === 'payment_confirmed' ||
          o.status === 'payment_sent'
        );
      })
      .sort((a, b) => {
        const aDone = a.status === 'completed' ? 1 : 0;
        const bDone = b.status === 'completed' ? 1 : 0;
        if (bDone !== aDone) return bDone - aDone;
        return b.updatedAt - a.updatedAt;
      });
  }, [orders, viewerPubkey, normMerchant, listingAddress]);

  useEffect(() => {
    if (!open) return;
    setRating(5);
    setKindType('review');
    setSelectedTags([]);
    setLinkedOrderId(orderId ?? eligibleOrders[0]?.orderId ?? '');
    setContent('');
    setError(null);
    setSubmitting(false);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // Reset only when modal opens or target order/merchant changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, normMerchant, listingAddress, orderId]);

  if (!open) return null;

  const derivedSentiment = sentimentFromRating(rating);
  const trimmedOrderId = linkedOrderId.trim();
  const linkedOrderVerified = trimmedOrderId
    ? isOrderVerified(trimmedOrderId, listingAddress)
    : false;

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= 10) return prev;
      return [...prev, tag];
    });
  };

  const handleSelectSentiment = (target: ReviewSentiment, defaultRating: ReviewStarRating) => {
    if (derivedSentiment !== target) {
      setRating(defaultRating);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!viewerPubkey || isSelf) return;

    const effectiveReviewId =
      trimmedOrderId ||
      listingAddress ||
      `merchant-${normMerchant.slice(0, 16)}`;

    const input = {
      reviewId: effectiveReviewId,
      merchantPubkey: normMerchant,
      listingAddress: listingAddress ?? null,
      orderId: trimmedOrderId || null,
      rating,
      kindType,
      tags: selectedTags,
      content: content.trim(),
    };

    const validation = validateReviewInput(input);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await publishReview(input);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish signed review.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-modal-title"
      onClick={onClose}
    >
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.3rem' }}>
              SIGNED REPUTATION · KIND 30404
            </div>
            <h2 id="review-modal-title" className="modal-title">
              Write a Marketplace Review
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close review modal"
          >
            ×
          </button>
        </div>

        <div className="modal-body">
          {/* Merchant / Listing Context Bar */}
          <div
            className="panel"
            style={{
              padding: '0.75rem 0.95rem',
              background: 'var(--paper)',
              marginBottom: '1rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
            }}
          >
            <Avatar
              pubkey={normMerchant}
              profile={merchantProfile}
              src={stall?.avatarUrl}
              name={merchantName}
              size={36}
            />
            <div style={{ minWidth: 0 }}>
              <div className="mono-micro muted">REVIEWING MERCHANT</div>
              <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{merchantName}</div>
              {listingTitle && (
                <div className="mono-micro" style={{ color: 'var(--rust)', marginTop: '0.15rem' }}>
                  LISTING: {listingTitle}
                </div>
              )}
            </div>
          </div>

          {!viewerPubkey ? (
            <div className="callout" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>
                Sign in with your Nostr key to publish a cryptographically signed review (
                <code className="inline-code">kind: 30404</code>).
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    onClose();
                    openAuthModal();
                  }}
                >
                  SIGN IN WITH NOSTR →
                </button>
              </div>
            </div>
          ) : isSelf ? (
            <div className="callout callout-gold">
              You are viewing your own storefront. Self-reviews are automatically excluded from
              marketplace reputation calculations.
            </div>
          ) : (
            <form id="review-modal-form" onSubmit={(e) => void handleSubmit(e)}>
              {/* Entry Kind: Review vs Dispute */}
              <div className="field-group">
                <label className="field-label">ENTRY TYPE</label>
                <div className="rail-toggle-grid">
                  <button
                    type="button"
                    className={`rail-toggle-btn${kindType === 'review' ? ' selected' : ''}`}
                    onClick={() => setKindType('review')}
                  >
                    <span>BUYER REVIEW</span>
                    <span className="mono-micro">STANDARD</span>
                  </button>
                  <button
                    type="button"
                    className={`rail-toggle-btn${kindType === 'dispute' ? ' selected' : ''}`}
                    onClick={() => {
                      setKindType('dispute');
                      if (rating > 2) setRating(1);
                    }}
                  >
                    <span>DISPUTE REPORT</span>
                    <span className="mono-micro" style={{ color: 'var(--rust)' }}>
                      FLAGGED
                    </span>
                  </button>
                </div>
              </div>

              {/* Star Rating & Derived Sentiment */}
              <div className="form-grid-2" style={{ marginBottom: '1rem' }}>
                <div>
                  <label className="field-label">STAR RATING</label>
                  <div
                    style={{
                      padding: '0.55rem 0.75rem',
                      border: '1px solid var(--line-strong)',
                      background: 'var(--paper)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <StarRating
                      rating={rating}
                      interactive
                      size="lg"
                      showNumeric
                      onChange={(next) => setRating(next)}
                    />
                  </div>
                </div>

                <div>
                  <label className="field-label">SENTIMENT</label>
                  <div className="filter-pill-list">
                    {SENTIMENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`filter-pill${derivedSentiment === opt.value ? ' active' : ''}`}
                        onClick={() => handleSelectSentiment(opt.value, opt.defaultRating)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Curated Tags */}
              <div className="field-group">
                <label className="field-label">
                  HIGHLIGHT TAGS ({selectedTags.length}/10)
                </label>
                <div className="filter-pill-list">
                  {curatedTags.map((tag) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`filter-pill${active ? ' active' : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleTag(tag)}
                      >
                        {formatTagLabel(tag)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional Order Link */}
              <div className="field-group">
                <label htmlFor="review-order-id" className="field-label">
                  LINKED ORDER ID (OPTIONAL · FOR VERIFIED PURCHASE BADGE)
                </label>

                {eligibleOrders.length > 0 && !orderId && (
                  <select
                    className="select input-mono"
                    style={{ marginBottom: '0.45rem' }}
                    value={
                      eligibleOrders.some((o) => o.orderId === linkedOrderId)
                        ? linkedOrderId
                        : ''
                    }
                    onChange={(e) => setLinkedOrderId(e.target.value)}
                  >
                    <option value="">— Select one of your orders with this merchant —</option>
                    {eligibleOrders.map((o) => {
                      const verified = isOrderVerified(o.orderId, o.listingAddress);
                      return (
                        <option key={o.orderId} value={o.orderId}>
                          {o.orderId} · {o.listingTitle} [{o.status.toUpperCase()}]
                          {verified ? ' ✓ VERIFIED' : ''}
                        </option>
                      );
                    })}
                  </select>
                )}

                <input
                  id="review-order-id"
                  type="text"
                  className="input input-mono"
                  placeholder="ord-..."
                  value={linkedOrderId}
                  readOnly={Boolean(orderId)}
                  onChange={(e) => setLinkedOrderId(e.target.value)}
                />
                <div className="field-hint">
                  {trimmedOrderId ? (
                    linkedOrderVerified ? (
                      <span style={{ color: 'var(--olive)', fontWeight: 600 }}>
                        ✓ Mutual completion receipts detected — this review will display the
                        VERIFIED PURCHASE badge.
                      </span>
                    ) : (
                      'Linked order does not yet have both buyer & seller kind: 30403 completion receipts. The badge upgrades automatically once both receipts are published.'
                    )
                  ) : (
                    'Leave blank for a general review, or link a completed order ID for a Verified Purchase badge.'
                  )}
                </div>
              </div>

              {/* Review Prose */}
              <div className="field-group" style={{ marginBottom: 0 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                  }}
                >
                  <label htmlFor="review-content" className="field-label">
                    REVIEW DETAILS
                  </label>
                  <span className="mono-micro muted">{content.length}/4000</span>
                </div>
                <textarea
                  id="review-content"
                  className="textarea"
                  rows={4}
                  maxLength={4000}
                  placeholder={
                    kindType === 'dispute'
                      ? 'Describe the issue objectively, including dates, settlement rail, and what resolution you sought…'
                      : defaultListingType === 'physical'
                        ? 'Share packaging quality, shipping speed, item condition, and settlement experience…'
                        : 'Share code/delivery quality, adherence to turnaround SLA, and communication…'
                  }
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                />
              </div>

              {error && (
                <div className="callout" style={{ marginTop: '0.85rem' }} role="alert">
                  {error}
                </div>
              )}
            </form>
          )}
        </div>

        <div className="modal-footer">
          <span className="mono-micro muted">
            PUBLISHED PUBLICLY ON RELAY · NO ORDER AMOUNTS INCLUDED
          </span>
          <div style={{ display: 'flex', gap: '0.55rem' }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
              CANCEL
            </button>
            {viewerPubkey && !isSelf && (
              <button
                type="submit"
                form="review-modal-form"
                className="btn btn-sm"
                disabled={submitting}
              >
                {submitting
                  ? 'SIGNING & PUBLISHING…'
                  : kindType === 'dispute'
                    ? 'PUBLISH DISPUTE →'
                    : 'PUBLISH REVIEW →'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
