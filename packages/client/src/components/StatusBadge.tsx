import React from 'react';
import type { ListingStatus, ModerationStatus, OrderStatus } from '@scruple-marketplace/shared';

export type BadgeStatusKind =
  | ListingStatus
  | OrderStatus
  | ModerationStatus
  | 'verified'
  | 'dispute';

export interface StatusBadgeProps {
  status: BadgeStatusKind;
  showDot?: boolean;
  label?: string;
}

const STATUS_META: Record<
  BadgeStatusKind,
  { text: string; tone: 'olive' | 'gold' | 'rust' | 'neutral'; pulse?: boolean }
> = {
  active: { text: 'ACTIVE', tone: 'olive' },
  paused: { text: 'PAUSED', tone: 'gold' },
  sold: { text: 'SOLD OUT', tone: 'neutral' },
  requested: { text: 'REQUESTED', tone: 'gold', pulse: true },
  accepted: { text: 'AWAITING PAYMENT', tone: 'gold', pulse: true },
  payment_sent: { text: 'PAYMENT SENT', tone: 'gold', pulse: true },
  payment_confirmed: { text: 'PAYMENT CONFIRMED', tone: 'olive' },
  fulfilled: { text: 'FULFILLED', tone: 'olive' },
  completed: { text: 'COMPLETED', tone: 'olive' },
  declined: { text: 'DECLINED', tone: 'rust' },
  cancelled: { text: 'CANCELLED', tone: 'neutral' },
  verified: { text: 'VERIFIED ORDER', tone: 'olive' },
  dispute: { text: 'DISPUTE', tone: 'rust' },
  pending: { text: 'PENDING REVIEW', tone: 'gold', pulse: true },
  approved: { text: 'APPROVED · LIVE', tone: 'olive' },
  rejected: { text: 'REJECTED', tone: 'rust' },
  removed: { text: 'REMOVED', tone: 'neutral' },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  showDot = true,
  label,
}) => {
  const meta = STATUS_META[status] ?? { text: String(status).toUpperCase(), tone: 'neutral' };
  const dotTone = meta.tone === 'neutral' ? 'muted' : meta.tone;

  return (
    <span className={`badge badge-${meta.tone}`}>
      {showDot && (
        <span
          className={`status-dot status-dot-${dotTone}${meta.pulse ? ' status-dot-pulse' : ''}`}
          aria-hidden="true"
        />
      )}
      {label ?? meta.text}
    </span>
  );
};
