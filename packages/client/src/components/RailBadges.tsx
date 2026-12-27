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
  if (rails && rails.length === 0) return null;

  return (
    <span className={`rail-badges${className ? ` ${className}` : ''}`}>
      <span
        className={`rail-badge rail-badge--ecash${selectedRail === 'xsl-ecash' ? ' rail-badge--selected' : ''}`}
        title="Instant Scruple eCash payment"
      >
        {compact ? 'eCash' : 'Scruple eCash'}
      </span>
    </span>
  );
};
