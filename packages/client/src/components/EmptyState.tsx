import React from 'react';

export interface EmptyStateProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  children?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  eyebrow,
  title,
  description,
  actionLabel,
  onAction,
  children,
}) => (
  <div className="empty-state">
    {eyebrow && <div className="eyebrow">{eyebrow}</div>}
    <h3 className="empty-state-title">{title}</h3>
    {description && <p className="empty-state-desc">{description}</p>}
    {(actionLabel && onAction) || children ? (
      <div className="empty-state-actions">
        {actionLabel && onAction && (
          <button type="button" className="btn btn-sm" onClick={onAction}>
            {actionLabel}
          </button>
        )}
        {children}
      </div>
    ) : null}
  </div>
);
