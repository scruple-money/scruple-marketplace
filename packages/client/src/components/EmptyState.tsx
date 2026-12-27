import React from 'react';

export interface EmptyStateProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  headingAs?: 'h1' | 'h2' | 'h3';
  children?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  eyebrow,
  title,
  description,
  actionLabel,
  onAction,
  headingAs = 'h2',
  children,
}) => {
  const Heading = headingAs;
  return (
    <div className="empty-state">
      {eyebrow && <div className="eyebrow">{eyebrow}</div>}
      <Heading className="empty-state-title">{title}</Heading>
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
};
