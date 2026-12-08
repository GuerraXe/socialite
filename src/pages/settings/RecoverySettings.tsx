import { useEffect, useState } from 'react';
import { RecoveryKeyView } from '../../components/account/RecoveryKeyView';
import { Button } from '../../components/Button';
import { Panel } from '../../components/Panel';
import type { Account } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { formatDate } from './UsernameSettings';

/**
 * Export recovery information. The key can only be shown again if the user
 * opted in to an encrypted copy on this device; SociaLite's server has none.
 */
export function RecoverySettings({ account }: { account: Account }) {
  const { vault } = useAccount();
  const [hasCopy, setHasCopy] = useState<boolean | null>(null);
  const [phrase, setPhrase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    vault.has(account.id).then(
      (has) => live && setHasCopy(has),
      () => live && setHasCopy(false),
    );
    return () => {
      live = false;
    };
  }, [vault, account.id]);

  const reveal = async () => {
    setError(null);
    const loaded = await vault.load(account.id).catch(() => null);
    if (loaded) setPhrase(loaded);
    else setError('The copy on this device could not be opened. It may have been made by a different browser profile.');
  };

  const removeCopy = async () => {
    if (!window.confirm('Remove the encrypted copy of your recovery key from this device?')) return;
    await vault.clear();
    setPhrase(null);
    setHasCopy(false);
  };

  return (
    <Panel title="Recovery key">
      <div className="stack">
        {account.recovery_confirmed_at ? (
          <p>
            You confirmed saving your recovery key on {formatDate(account.recovery_confirmed_at)}. Keep it safe: it's the
            only way to sign in on another device.
          </p>
        ) : (
          <p className="notice notice--danger" role="alert">
            You never confirmed saving your recovery key. If you sign out or lose this device without it, your account
            can't be recovered.
          </p>
        )}

        {hasCopy === true && !phrase && (
          <>
            <p>An encrypted copy of your recovery key is kept on this device.</p>
            <div className="form-actions">
              <Button onClick={reveal} variant="primary">
                Show recovery key
              </Button>
              <Button onClick={removeCopy}>Remove copy from this device</Button>
            </div>
          </>
        )}
        {phrase && (
          <>
            <p>Make sure nobody can see your screen.</p>
            <RecoveryKeyView phrase={phrase} username={account.username} />
            <div className="form-actions">
              <Button onClick={() => setPhrase(null)}>Hide</Button>
            </div>
          </>
        )}
        {hasCopy === false && (
          <div>
            <p>
              Your recovery key is not stored on this device, and SociaLite's server never had it. To export it, use the
              file or words you saved when you joined.
            </p>
            <p className="muted">
              Lost it? You're still signed in here, so your account keeps working on this device. Don't sign out or clear
              this browser's data. Replacing a lost key isn't supported yet; it's planned after launch.
            </p>
          </div>
        )}
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}
