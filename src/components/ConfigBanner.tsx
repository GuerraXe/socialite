import type { SupabaseConfig } from '../lib/config';
import { Icon } from './Icon';

/** Shown on every page when the Supabase environment variables are missing or wrong. */
export function ConfigBanner({ config }: { config: SupabaseConfig }) {
  if (config.status === 'ok') return null;
  const danger = config.status === 'invalid';
  return (
    <div className={danger ? 'notice notice--danger' : 'notice'} role={danger ? 'alert' : 'status'}>
      <Icon name={danger ? 'error' : 'construction'} />
      <div>
        <p className="notice__title">Not connected to Supabase</p>
        {config.status === 'missing' ? (
          <p>
            Missing <code>{config.missing.join(', ')}</code>.
            Copy <code>.env.example</code> to <code>.env.local</code> and fill it in (see the README). The site still
            loads, but nothing that needs the database can work.
          </p>
        ) : (
          <ul>
            {config.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
