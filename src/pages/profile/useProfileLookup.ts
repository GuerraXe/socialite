import { useEffect, useState } from 'react';
import type { PublicProfile } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';

export type Lookup =
  | { state: 'loading' }
  | { state: 'found'; profile: PublicProfile }
  | { state: 'missing' }
  | { state: 'error' }
  | { state: 'unavailable' };

/** Loads a public profile by username. `adjust` lets a page update a count it shows (e.g. after Follow). */
export function useProfileLookup(username: string, enabled = true) {
  const { api } = useAccount();
  const [lookup, setLookup] = useState<Lookup>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    if (!api) return setLookup({ state: 'unavailable' });
    let live = true;
    setLookup({ state: 'loading' });
    api.publicProfile(username).then(
      (profile) => live && setLookup(profile ? { state: 'found', profile } : { state: 'missing' }),
      () => live && setLookup({ state: 'error' }),
    );
    return () => {
      live = false;
    };
  }, [api, username, enabled, attempt]);

  const adjust = (change: Partial<PublicProfile>) =>
    setLookup((l) => (l.state === 'found' ? { state: 'found', profile: { ...l.profile, ...change } } : l));

  return { lookup, retry: () => setAttempt((a) => a + 1), adjust };
}
