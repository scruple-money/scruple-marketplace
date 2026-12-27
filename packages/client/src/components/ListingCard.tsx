import React, { useEffect, useState } from 'react';
import {
  getCategoryBySlug,
  SCRUPLE_SYMBOL,
  type ListingType,
  type MarketplaceListing,
} from '@scruple-marketplace/shared';
import { summarizeExcerpt } from '../lib/content';
import { getDisplayName } from '../lib/profile-pool';
import { listingPath } from '../lib/routes';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { RailBadges } from './RailBadges';
import { ScrupleAmount } from './ScrupleAmount';
import { StarRating } from './StarRating';
import { StatusBadge } from './StatusBadge';

export interface ListingCardProps {
  listing: MarketplaceListing;
  onNavigate: (path: string) => void;
  showStatusBadge?: boolean;
}

const TYPE_LABEL: Record<ListingType, string> = {
  physical: 'PHYSICAL',
  digital: 'DIGITAL',
  service: 'SERVICE',
};

function getMicroAvailabilityLabel(listing: MarketplaceListing): string {
  if (listing.status === 'sold') return 'SOLD OUT';
  if (listing.status === 'paused') return 'PAUSED';
  if (listing.listingType === 'physical') {
    if (listing.stock === null) return 'IN STOCK';
    if (listing.stock <= 0) return 'OUT OF STOCK';
    return `${listing.stock} IN STOCK`;
  }
  if (listing.turnaround) return listing.turnaround.toUpperCase();
  return listing.listingType === 'digital' ? 'DIGITAL DELIVERY' : 'FIXED SCOPE';
}

export const ListingCard: React.FC<ListingCardProps> = ({
  listing,
  onNavigate,
  showStatusBadge = false,
}) => {
  const { getStall, getListingReputation, getMerchantReputation } = useMarketplace();
  const profile = useProfile(listing.pubkey);
  const stall = getStall(listing.pubkey, listing.stallId ?? undefined);

  const primaryImage = listing.images[0] ?? null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [primaryImage]);

  const href = listingPath(listing.pubkey, listing.slug);
  const categoryObj = getCategoryBySlug(listing.category);
  const categoryName = categoryObj?.name ?? listing.category;
  const merchantName = stall?.name?.trim() || getDisplayName(listing.pubkey, profile);

  const listingRep = getListingReputation(listing.addressTag);
  const merchantRep = getMerchantReputation(listing.pubkey);
  const displayRep = listingRep.totalReviews > 0 ? listingRep : merchantRep;

  const summaryText =
    listing.summary.trim() || summarizeExcerpt(listing.description, 130);
  const availabilityText = getMicroAvailabilityLabel(listing);

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(href);
  };

  return (
    <a href={href} className="listing-card" onClick={handleClick}>
      <div className="listing-card-media">
        {primaryImage && !imgFailed ? (
          <img
            src={primaryImage}
            alt={listing.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="listing-card-placeholder" aria-hidden="true">
            <span
              className="glyph"
              style={{
                fontSize: '2.6rem',
                lineHeight: 1,
                color: 'var(--rust)',
              }}
            >
              {SCRUPLE_SYMBOL}
            </span>
            <span
              className="mono-micro"
              style={{
                color: 'var(--ink-2)',
                padding: '0.16rem 0.45rem',
                border: '1px solid var(--line-strong)',
                background: 'var(--paper-hi)',
              }}
            >
              {categoryName}
            </span>
          </div>
        )}

        <div className="listing-card-badges-overlay">
          <span
            className="badge"
            style={{
              background: 'var(--paper-hi)',
              color: 'var(--ink)',
              border: '1px solid var(--line-strong)',
            }}
          >
            {TYPE_LABEL[listing.listingType]}
          </span>
          {(showStatusBadge || listing.status !== 'active') && (
            <StatusBadge status={listing.status} showDot />
          )}
        </div>
      </div>

      <div className="listing-card-body">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <span className="listing-card-category">{categoryName}</span>
          <span
            className="mono-micro"
            style={{
              color:
                listing.status === 'active' &&
                (listing.stock === null || listing.stock > 0)
                  ? 'var(--olive)'
                  : 'var(--muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: '52%',
            }}
            title={availabilityText}
          >
            {availabilityText}
          </span>
        </div>

        <h3 className="listing-card-title">{listing.title}</h3>

        {summaryText && <p className="listing-card-summary">{summaryText}</p>}

        <div className="listing-card-merchant">
          <span className="listing-card-merchant-id">
            <Avatar
              pubkey={listing.pubkey}
              profile={profile}
              src={stall?.avatarUrl}
              name={merchantName}
              size={22}
            />
            <span className="listing-card-merchant-name">{merchantName}</span>
          </span>
          {displayRep.totalReviews > 0 && (
            <StarRating
              rating={displayRep.averageRating}
              count={displayRep.totalReviews}
              size="sm"
              showNumeric
            />
          )}
        </div>
      </div>

      <div className="listing-card-footer">
        <ScrupleAmount grains={listing.priceGrains} size="md" />
        <RailBadges rails={listing.acceptedRails} compact />
      </div>
    </a>
  );
};
