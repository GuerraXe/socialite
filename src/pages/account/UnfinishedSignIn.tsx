import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/Button';
import { Panel } from '../../components/Panel';
import { useAccount } from '../../lib/account/AccountProvider';

/**
 * Signed in, but no profile: a sign-up was interrupted (tab closed, connection
 * lost) before the account was finished. Its recovery key was never shown, so
 * the safe fix is to remove that empty sign-in and start again.
 */
export function UnfinishedSignIn() {
  const { api, vault } = useAccount();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!api) return null;

  const startOver = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(null);
      await vault.clear().catch(() => undefined);
      navigate('/account', { replace: true, state: { notice: 'sign-up-removed' } });
    } catch {
      setError('Could not remove it. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Your sign-up didn't finish">
      <p>
        This device is signed in, but the account was never completed: there's no username or profile yet, and its recovery
        key was never shown. Nothing has been posted with it.
      </p>
      <p>Remove this unfinished sign-up and create your account again.</p>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <Button variant="primary" onClick={startOver} disabled={busy}>
          {busy ? 'Removing…' : 'Remove it and start again'}
        </Button>
      </div>
    </Panel>
  );
}
