import type { ReactNode } from 'react';
import type { Paged } from '../../lib/social/usePaged';
import { Button } from '../Button';
import { ErrorState, LoadingState } from '../States';

/**
 * A newest-first list with a "Load older" button at the end (no endless
 * scrolling). Handles the loading, empty and error states.
 */
export function PagedList<T>({
  list,
  label,
  loadingLabel,
  empty,
  moreLabel = 'Load older',
  children,
}: {
  list: Paged<T>;
  /** Accessible name of the list, e.g. "Posts by @alice". */
  label: string;
  loadingLabel: string;
  empty: ReactNode;
  moreLabel?: string;
  children: (item: T) => ReactNode;
}) {
  if (list.status === 'loading') return <LoadingState label={loadingLabel} />;
  if (list.status === 'error') {
    return (
      <ErrorState onRetry={list.reload} title="Could not load this">
        Check your connection and try again.
      </ErrorState>
    );
  }
  if (list.items.length === 0) return <>{empty}</>;
  return (
    <div className="paged">
      <ul className="paged__list" aria-label={label}>
        {list.items.map((item) => children(item))}
      </ul>
      {list.hasMore && (
        <div className="paged__more">
          <Button onClick={list.loadMore} disabled={list.loadingMore}>
            {list.loadingMore ? 'Loading…' : moreLabel}
          </Button>
          {list.moreError && (
            <p className="field__error" role="alert">
              Could not load more. Try again.
            </p>
          )}
        </div>
      )}
      {!list.hasMore && list.items.length > 5 && <p className="paged__end muted">That's everything. You're all caught up.</p>}
    </div>
  );
}
