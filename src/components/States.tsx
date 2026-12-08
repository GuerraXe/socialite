import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { Button } from './Button';

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p className="state__body">{label}</p>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="state">
      <Icon name="empty" className="state__icon" />
      <p className="state__title">{title}</p>
      {children && <p className="state__body">{children}</p>}
      {action && <div className="state__action">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  children,
  onRetry,
}: {
  title?: string;
  children?: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <div className="state state--error" role="alert">
      <Icon name="error" className="state__icon" />
      <p className="state__title">{title}</p>
      {children && <p className="state__body">{children}</p>}
      {onRetry && (
        <div className="state__action">
          <Button onClick={onRetry} size="small">
            <Icon name="refresh" /> Try again
          </Button>
        </div>
      )}
    </div>
  );
}
