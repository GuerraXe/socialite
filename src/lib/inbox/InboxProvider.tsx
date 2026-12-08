import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAccount } from '../account/AccountProvider';
import type { InboxApi, InboxCounts, LiveEvent, LiveStatus } from './api';

/** How often to check for news when the live connection is down. */
export const POLL_MS = 20_000;

/** A live event, or 'refresh': "check again" (after reconnecting, returning to the tab, or a poll). */
export type InboxSignal = LiveEvent | { kind: 'refresh' };

interface InboxContextValue {
  /** null when not connected to Supabase. */
  api: InboxApi | null;
  /** Badge numbers for the signed-in member (zeros otherwise). */
  counts: InboxCounts;
  live: LiveStatus;
  refreshCounts(): void;
  /** Hears every live event for this member. Returns a function that stops listening. */
  listen(cb: (signal: InboxSignal) => void): () => void;
}

const ZERO: InboxCounts = { notifications: 0, messages: 0 };
const InboxContext = createContext<InboxContextValue>({
  api: null,
  counts: ZERO,
  live: 'offline',
  refreshCounts: () => undefined,
  listen: () => () => undefined,
});

/**
 * Keeps the Messages and Notifications badges up to date and passes live
 * updates (Supabase Realtime) to whichever page is open. If the live
 * connection drops, it checks every 20 seconds instead, and whenever the tab
 * comes back into view, so nothing needs a manual refresh.
 */
export function InboxProvider({ api, children }: { api: InboxApi | null; children: ReactNode }) {
  const { state } = useAccount();
  const userId = state.status === 'ready' ? state.userId : null;
  const [counts, setCounts] = useState<InboxCounts>(ZERO);
  const [live, setLive] = useState<LiveStatus>('offline');
  const listeners = useRef(new Set<(s: InboxSignal) => void>());
  const generation = useRef(0);

  const emit = useCallback((s: InboxSignal) => {
    for (const l of [...listeners.current]) l(s);
  }, []);

  const refreshCounts = useCallback(() => {
    if (!api || !userId) return;
    const gen = generation.current;
    api.counts().then(
      (c) => gen === generation.current && setCounts(c),
      () => undefined, // Keep the old numbers; the next update will try again.
    );
  }, [api, userId]);

  useEffect(() => {
    generation.current++;
    setCounts(ZERO);
    if (!api || !userId) {
      setLive('offline');
      return;
    }
    refreshCounts();
    let previous: LiveStatus = 'connecting';
    const stop = api.subscribe(
      userId,
      (event) => {
        refreshCounts();
        emit(event);
      },
      (status) => {
        setLive(status);
        // Reconnected: catch up on anything sent while the connection was down.
        if (status === 'live' && previous === 'offline') {
          refreshCounts();
          emit({ kind: 'refresh' });
        }
        previous = status;
      },
    );
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      refreshCounts();
      emit({ kind: 'refresh' });
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [api, userId, refreshCounts, emit]);

  // Fallback while the live connection is down.
  useEffect(() => {
    if (!api || !userId || live !== 'offline') return;
    const timer = window.setInterval(() => {
      refreshCounts();
      emit({ kind: 'refresh' });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [api, userId, live, refreshCounts, emit]);

  const listen = useCallback((cb: (s: InboxSignal) => void) => {
    listeners.current.add(cb);
    return () => {
      listeners.current.delete(cb);
    };
  }, []);

  const value = useMemo(
    () => ({ api, counts: userId ? counts : ZERO, live, refreshCounts, listen }),
    [api, userId, counts, live, refreshCounts, listen],
  );
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxContextValue {
  return useContext(InboxContext);
}

/** Calls `cb` for every live signal while the component is shown (always the newest `cb`). */
export function useInboxSignal(cb: (s: InboxSignal) => void) {
  const { listen } = useInbox();
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => listen((s) => ref.current(s)), [listen]);
}
