import { useState, type FormEvent } from 'react';
import { normalizeUsername } from '../../../supabase/functions/_shared/rules.ts';
import { UsernameField, useUsernameCheck } from '../../components/account/UsernameField';
import { Button } from '../../components/Button';
import { Panel } from '../../components/Panel';
import { AccountError, type Account } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Change username: once every 30 days; the old name is held for you for 30 days. */
export function UsernameSettings({ account, now = new Date() }: { account: Account; now?: Date }) {
  const { api, setAccount } = useAccount();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useUsernameCheck(value, account.username);
  const nextChange = account.next_username_change_at;
  const locked = nextChange !== null && new Date(nextChange) > now;
  if (!api) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = normalizeUsername(value);
    if (!name || name === account.username) return;
    if (check.state === 'checked' && check.status !== 'available') return;
    const ok = window.confirm(
      `Change @${account.username} to @${name}?\n\n` +
        `You won't be able to change it again for 30 days. Links to @${account.username} will stop working, ` +
        `and @${account.username} is held for you for 30 days so nobody else can take it.`,
    );
    if (!ok) return;
    setBusy(true);
    setError(undefined);
    setMessage(null);
    try {
      const updated = await api.changeUsername(name);
      setAccount(updated);
      setValue('');
      setMessage(`Your username is now @${updated.username}.`);
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not change your username. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Username">
      <p>
        Your username is <strong>@{account.username}</strong>.
      </p>
      {locked ? (
        <p className="muted">
          You changed it recently. You can change it again on <strong>{formatDate(nextChange!)}</strong>.
        </p>
      ) : (
        <form onSubmit={submit} noValidate aria-busy={busy}>
          <UsernameField label="New username" value={value} onChange={setValue} check={check} error={error} disabled={busy} />
          <p className="field__hint">
            You can change your username once every 30 days. Your old username is held for you for 30 days, so nobody
            else can take it and pretend to be you.
          </p>
          <div className="form-actions">
            <Button type="submit" disabled={busy || !normalizeUsername(value)}>
              {busy ? 'Changing…' : 'Change username'}
            </Button>
          </div>
        </form>
      )}
      {message && (
        <p className="field__status" role="status">
          {message}
        </p>
      )}
    </Panel>
  );
}
