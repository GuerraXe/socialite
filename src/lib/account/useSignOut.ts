import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAccount } from './AccountProvider';

export const SIGN_OUT_WARNING =
  'Sign out of this device?\n\nTo sign in again you will need your 24-word recovery key or recovery file. Nobody can reset it for you.';

/** Signs out on this device only, after a warning, and erases any device copy of the recovery key. */
export function useSignOut() {
  const { api, vault } = useAccount();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signOut = useCallback(async () => {
    if (!api || !window.confirm(SIGN_OUT_WARNING)) return;
    setError(null);
    setBusy(true);
    try {
      await api.signOut();
      await vault.clear().catch(() => undefined);
      navigate('/account', { state: { notice: 'signed-out' } });
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  }, [api, vault, navigate]);

  return { signOut, error, busy };
}
