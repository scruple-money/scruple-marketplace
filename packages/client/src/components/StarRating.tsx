import React, { useState } from 'react';
import type { ReviewStarRating } from '@scruple-marketplace/shared';

export interface StarRatingProps {
  rating: number;
  count?: number;
  size?: 'sm' | 'md' | 'lg';
  showNumeric?: boolean;
  interactive?: boolean;
  onChange?: (rating: ReviewStarRating) => void;
  ariaLabel?: string;
}

const STAR_SIZES: Record<'sm' | 'md' | 'lg', number> = {
  sm: 13,
  md: 16,
  lg: 22,
};

const STARS: readonly ReviewStarRating[] = [1, 2, 3, 4, 5];

const StarSvg: React.FC<{ filled: boolean; size: number }> = ({ filled, size }) => (
  <svg
    className={`star-icon${filled ? ' star-icon--filled' : ''}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="1.8"
    aria-hidden="true"
  >
    <polygon points="12 2.5 14.95 8.48 21.55 9.44 16.77 14.1 17.9 20.68 12 17.58 6.1 20.68 7.23 14.1 2.45 9.44 9.05 8.48 12 2.5" />
  </svg>
);

export const StarRating: React.FC<StarRatingProps> = ({
  rating,
  count,
  size = 'md',
  showNumeric = false,
  interactive = false,
  onChange,
  ariaLabel,
}) => {
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const px = STAR_SIZES[size];
  const displayValue = hoverRating ?? rating;

  if (interactive && onChange) {
    return (
      <div
        className="star-rating"
        role="radiogroup"
        aria-label={ariaLabel ?? 'Select star rating'}
        onMouseLeave={() => setHoverRating(null)}
      >
        <div className="star-rating-stars">
          {STARS.map((star) => {
            const filled = star <= displayValue;
            return (
              <button
                key={star}
                type="button"
                role="radio"
                aria-checked={Math.round(rating) === star}
                aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                className="star-btn"
                onMouseEnter={() => setHoverRating(star)}
                onFocus={() => setHoverRating(star)}
                onBlur={() => setHoverRating(null)}
                onClick={() => onChange(star)}
              >
                <StarSvg filled={filled} size={px} />
              </button>
            );
          })}
        </div>
        {showNumeric && <span className="star-rating-score">{displayValue.toFixed(1)}</span>}
      </div>
    );
  }

  const rounded = Math.round(rating);
  return (
    <span
      className="star-rating"
      aria-label={
        ariaLabel ??
        (count !== undefined
          ? `${rating.toFixed(1)} out of 5 stars from ${count} reviews`
          : `${rating.toFixed(1)} out of 5 stars`)
      }
    >
      <span className="star-rating-stars">
        {STARS.map((star) => (
          <StarSvg key={star} filled={star <= rounded} size={px} />
        ))}
      </span>
      {showNumeric && rating > 0 && (
        <span className="star-rating-score">{rating.toFixed(1)}</span>
      )}
      {count !== undefined && <span className="star-rating-count">({count})</span>}
    </span>
  );
};
