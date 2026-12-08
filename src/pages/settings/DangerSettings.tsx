import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { normalizeUsername } from '../../../supabase/functions/_shared/rules.ts';
import { Button } from '../../components/Button';
import { TextField } from '../../components/Field';
import { Panel } from '../../components/Panel';
import { AccountError, type Account } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { useSignOut } from '../../lib/account/useSignOut';

/** Sign out of this device. */
export function DeviceSettings() {
  const { signOut, error, busy } = useSignOut();
  return (
    <Panel title="This device">
      <p>
        You stay signed in on this device until you sign out. Signing out here doesn't affect your other devices. To sign
        back in, you'll need your recovery key.
      </p>
      <div className="form-actions">
        <Button onClick={signOut} disabled={busy}>
          {busy ? 'Signing out…' : 'Sign out of this device'}
        </Button>
      </div>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Panel>
  );
}

/** Permanently delete the account. */
export function DeleteAccountSettings({ account }: { account: Account }) {
  const { api, vault } = useAccount();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = normalizeUsername(typed) === account.username;
  if (!api) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(typed);
      await vault.clear().catch(() => undefined);
      navigate('/account', { replace: true, state: { notice: 'deleted' } });
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not delete the account. Try again.');
      setBusy(false);
    }
  };

  return (
    <Panel title="Delete account">
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <p>
          This permanently deletes your account and signs out every device. It can't be undone, and your recovery key
          will stop working.
        </p>
        <ul className="confirm-box__list">
          <li>Deleted: your profile, picture and header, every post and comment you wrote, your likes and follows.</li>
          <li>Deleted: every photo and video you uploaded, from storage, not just hidden.</li>
          <li>
            Deleted: every message you sent, in every chat. Other people keep their own messages; your name shows as
            “Account unavailable”.
          </li>
          <li>Deleted: your blocks, notifications, and any appeals you made.</li>
          <li>
            Kept: reports you sent, with your name removed (so moderators can finish them), and the moderation log,
            which keeps your old username beside past decisions about you. Copies of your posts inside reports are
            erased.
          </li>
          <li>Your username is held for 30 days so nobody can impersonate you, then anyone can take it.</li>
        </ul>
        <TextField
          label={`Type your username (${account.username}) to confirm`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={busy}
        />
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" className="button--danger" disabled={!matches || busy}>
            {busy ? 'Deleting…' : 'Delete my account forever'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
