import { useCallback, useEffect, useState } from 'react';
import type { SupabaseConfig } from '../lib/config';
import { checkSupabaseConnection, type ConnectionResult } from '../lib/connection';
import { EmptyState, ErrorState, LoadingState } from './States';

/** Live check that the configured Supabase project answers. */
export function ConnectionStatus({
  config,
  check = checkSupabaseConnection,
}: {
  config: SupabaseConfig;
  check?: typeof checkSupabaseConnection;
}) {
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (config.status !== 'ok') return;
    let active = true;
    setResult(null);
    check(config.url, config.key).then((r) => active && setResult(r));
    return () => {
      active = false;
    };
  }, [config, check, attempt]);

  if (config.status !== 'ok') {
    return (
      <EmptyState title="No Supabase project configured">
        Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to <code>.env.local</code>, then
        restart the dev server.
      </EmptyState>
    );
  }
  if (!result) return <LoadingState label="Checking the connection to Supabase…" />;
  if (!result.ok) {
    return (
      <ErrorState title="Can't reach Supabase" onRetry={retry}>
        {result.reason}
      </ErrorState>
    );
  }
  return (
    <div className="state" role="status">
      <span className="badge badge--success">Connected</span>
      <p className="state__body">
        Supabase at <code>{new URL(config.url).host}</code> answered at {result.checkedAt.toLocaleTimeString()}.
      </p>
    </div>
  );
}
