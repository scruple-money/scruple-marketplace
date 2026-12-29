import React from 'react';
import type { ScrupleRail } from '@scruple-marketplace/shared';

export interface RailBadgesProps {
  rails?: readonly ScrupleRail[];
  compact?: boolean;
  selectedRail?: ScrupleRail | null;
  className?: string;
}

export const RailBadges: React.FC<RailBadgesProps> = ({
  rails,
  compact = false,
  selectedRail = null,
  className,
}) => {
  const effectiveRails: readonly ScrupleRail[] = rails ?? ['xsl-ecash'];
  if (effectiveRails.length === 0) return null;

  return (
    <span className={`rail-badges${className ? ` ${className}` : ''}`}>
      {effectiveRails.includes('xsl-ecash') && (
        <span
          className={`rail-badge rail-badge--ecash${selectedRail === 'xsl-ecash' ? ' rail-badge--selected' : ''}`}
          title="Instant Scruple eCash payment"
        >
          {compact ? 'eCash' : 'Scruple eCash'}
        </span>
      )}
      {effectiveRails.includes('xsl-l1') && (
        <span
          className={`rail-badge rail-badge--l1${selectedRail === 'xsl-l1' ? ' rail-badge--selected' : ''}`}
          title="Direct on-chain Scruple (XSL) — seller sends a fresh address per order"
        >
          {compact ? 'On-Chain' : 'On-Chain XSL'}
        </span>
      )}
    </span>
  );
};
