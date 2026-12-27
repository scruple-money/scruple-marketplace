import React from 'react';
import type { ScrupleRail } from '@scruple-marketplace/shared';

export interface RailBadgesProps {
  rails: readonly ScrupleRail[];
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
  if (!rails || rails.length === 0) return null;

  return (
    <span className={`rail-badges${className ? ` ${className}` : ''}`}>
      {rails.includes('xsl-l1') && (
        <span
          className={`rail-badge rail-badge--l1${selectedRail === 'xsl-l1' ? ' rail-badge--selected' : ''}`}
          title="Scruple Layer 1 On-Chain Settlement (XSL)"
        >
          {compact ? 'L1 XSL' : 'L1 XSL'}
        </span>
      )}
      {rails.includes('xsl-ecash') && (
        <span
          className={`rail-badge rail-badge--ecash${selectedRail === 'xsl-ecash' ? ' rail-badge--selected' : ''}`}
          title="SIP-0002 Post-Quantum Federated eCash (scashA…)"
        >
          {compact ? 'ECASH' : 'SIP-0002 ECASH'}
        </span>
      )}
    </span>
  );
};
