import { useCallback, useEffect, useRef, useState } from 'react';
import type { Cursor, Page } from './api';

export type PagedStatus = 'loading' | 'ready' | 'error';

export interface Paged<T> {
  status: PagedStatus;
  items: T[];
  hasMore: boolean;
  loadingMore: boolean;
  /** Set when loading an older page failed (the items already shown stay). */
  moreError: boolean;
  loadMore(): void;
  reload(): void;
  /** Removes items from the list (after deleting one). */
  remove(match: (item: T) => boolean): void;
  /** Changes items in place (after editing one). */
  update(match: (item: T) => boolean, change: (item: T) => T): void;
  /** Adds an item at the end (a new comment in an oldest-first list). */
  append(item: T): void;
  /**
   * Fetches the newest page again and folds it in without a loading state:
   * changed items are replaced, new ones added, and the list re-sorted newest
   * first by `sortKey` (used by live updates).
   */
  refreshNewest(sortKey: (item: T) => string): void;
}

/** Rows that already appear (e.g. one just added) are not shown twice when the next page arrives. */
const idOf = (item: unknown) => (item && typeof item === 'object' && 'id' in item ? (item as { id: unknown }).id : undefined);

/**
 * Loads a newest-first list one page at a time. `key` identifies the list:
 * when it changes, the list starts again from the newest page. Answers from an
 * older key are ignored, so a slow response can never overwrite a newer list.
 */
export function usePaged<T>(key: string | null, load: (cursor: Cursor | null) => Promise<Page<T>>): Paged<T> {
  const [status, setStatus] = useState<PagedStatus>('loading');
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<Cursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  // Always call the newest loader without restarting the list when it is re-created.
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (key === null) return;
    const gen = ++generation.current;
    setStatus('loading');
    setItems([]);
    setNext(null);
    setMoreError(false);
    setLoadingMore(false);
    loadRef.current(null).then(
      (page) => {
        if (gen !== generation.current) return;
        setItems(page.items);
        setNext(page.next);
        setStatus('ready');
      },
      () => gen === generation.current && setStatus('error'),
    );
  }, [key, attempt]);

  const loadMore = useCallback(() => {
    if (!next || loadingMore) return;
    const gen = generation.current;
    setLoadingMore(true);
    setMoreError(false);
    loadRef.current(next).then(
      (page) => {
        if (gen !== generation.current) return;
        setItems((old) => {
          const seen = new Set<unknown>(old.map(idOf).filter((id) => id !== undefined));
          return [...old, ...page.items.filter((i) => idOf(i) === undefined || !seen.has(idOf(i)))];
        });
        setNext(page.next);
        setLoadingMore(false);
      },
      () => {
        if (gen !== generation.current) return;
        setMoreError(true);
        setLoadingMore(false);
      },
    );
  }, [next, loadingMore]);

  const reload = useCallback(() => setAttempt((a) => a + 1), []);
  const remove = useCallback((match: (item: T) => boolean) => setItems((old) => old.filter((i) => !match(i))), []);
  const update = useCallback(
    (match: (item: T) => boolean, change: (item: T) => T) => setItems((old) => old.map((i) => (match(i) ? change(i) : i))),
    [],
  );
  const append = useCallback((item: T) => setItems((old) => [...old, item]), []);

  const refreshNewest = useCallback((sortKey: (item: T) => string) => {
    const gen = generation.current;
    loadRef.current(null).then(
      (page) => {
        if (gen !== generation.current) return;
        setStatus('ready');
        setItems((old) => {
          const fresh = new Map<unknown, T>(page.items.map((i) => [idOf(i), i]));
          // The fresh page is the truth for everything it covers: an old item in that
          // range that isn't in it any more was removed (an undone like, a left group).
          const oldest = page.items[page.items.length - 1];
          const covered = (i: T) => page.next === null || (oldest !== undefined && sortKey(i) >= sortKey(oldest));
          const kept = old.filter((i) => !fresh.has(idOf(i)) && !covered(i));
          const merged = [...page.items, ...kept];
          return merged.sort((a, b) => {
            const ka = sortKey(a);
            const kb = sortKey(b);
            if (ka !== kb) return ka < kb ? 1 : -1;
            return String(idOf(a)) < String(idOf(b)) ? 1 : -1;
          });
        });
        // The cursor still points at the oldest item already shown, so "Load older" keeps working.
        setNext((n) => n ?? page.next);
      },
      () => undefined, // A failed background refresh leaves the list as it was.
    );
  }, []);

  return { status, items, hasMore: next !== null, loadingMore, moreError, loadMore, reload, remove, update, append, refreshNewest };
}
