import React from 'react';
import {
  formatGrains,
  formatGrainsAsXsl,
  SCRUPLE_SYMBOL,
  SCRUPLE_TICKER,
} from '@scruple-marketplace/shared';

export interface ScrupleAmountProps {
  grains: number | bigint;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showGrains?: boolean;
  showTicker?: boolean;
  className?: string;
}

export const ScrupleAmount: React.FC<ScrupleAmountProps> = ({
  grains,
  size = 'md',
  showGrains = false,
  showTicker = true,
  className,
}) => {
  const xslText = formatGrainsAsXsl(grains);
  const grainsText = formatGrains(grains);

  return (
    <span
      className={`scruple-amount scruple-amount--${size}${className ? ` ${className}` : ''}`}
      title={`${xslText} ${SCRUPLE_TICKER} (${grainsText})`}
    >
      <span className="scruple-amount-main tabular">
        <span className="scruple-amount-glyph" aria-hidden="true">
          {SCRUPLE_SYMBOL}
        </span>
        <span>{xslText}</span>
        {showTicker && <span className="scruple-amount-ticker">{SCRUPLE_TICKER}</span>}
      </span>
      {showGrains && <span className="scruple-amount-grains">{grainsText}</span>}
    </span>
  );
};
