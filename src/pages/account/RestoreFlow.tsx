import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/Button';
import { Panel } from '../../components/Panel';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { parseRecoveryInput } from '../../lib/identity/recovery';

/** A brand-new auth user younger than this was created by this very restore attempt. */
const JUST_CREATED_MS = 5 * 60 * 1000;

export const UNKNOWN_KEY_MESSAGE =
  'No SociaLite account uses this recovery key. Check that the words are the ones you saved for SociaLite, or create a new account.';

/** Sign in on this device with the 24-word recovery key or the recovery file. */
export function RestoreFlow() {
  const { api, vault, setFlow, setAccount } = useAccount();
  const navigate = useNavigate();
  const fileId = useId();
  const [text, setText] = useState('');
  const [keepCopy, setKeepCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => setFlow(null), [setFlow]);

  if (!api) return null;

  async function openFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 64 * 1024) return setError('That file is too large to be a SociaLite recovery file.');
    setText(await file.text());
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!api) return;
    const parsed = parseRecoveryInput(text);
    if (!parsed.ok) return setError(parsed.error);
    setError(null);
    setBusy(true);
    setFlow('restore');
    try {
      const { createdAt } = await api.signInWithPhrase(parsed.phrase);
      const account = await api.myAccount();
      if (!account) {
        // Supabase signs in any valid key, creating an empty sign-in for unknown ones.
        // Remove it if this attempt just created it; otherwise simply sign out.
        const justCreated = createdAt !== null && Date.now() - Date.parse(createdAt) < JUST_CREATED_MS;
        if (justCreated) await api.deleteAccount(null).catch(() => api.signOut());
        else await api.signOut();
        setError(UNKNOWN_KEY_MESSAGE);
        return;
      }
      setAccount(account);
      if (keepCopy) await vault.save(account.id, parsed.phrase);
      setText('');
      setFlow(null);
      navigate('/profile');
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not sign in. Check your connection and try again.');
    } finally {
      setBusy(false);
      setFlow(null);
    }
  }

  return (
    <Panel title="Restore your account on this device">
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <div className="field">
          <label className="field__label" htmlFor={`${fileId}-words`}>
            Recovery key
          </label>
          <span className="field__hint" id={`${fileId}-hint`}>
            Type or paste your 24 words, separated by spaces, or open your recovery file below.
          </span>
          <textarea
            id={`${fileId}-words`}
            className="textarea recovery__input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby={`${fileId}-hint`}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            rows={4}
            disabled={busy}
          />
        </div>
        <div className="field">
          <label className="button button--secondary button--small file-button" htmlFor={fileId}>
            Open recovery file…
          </label>
          <input
            id={fileId}
            className="visually-hidden"
            type="file"
            accept=".txt,text/plain"
            disabled={busy}
            onChange={(e) => {
              void openFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        <label className="choice">
          <input type="checkbox" checked={keepCopy} onChange={(e) => setKeepCopy(e.target.checked)} disabled={busy} />
          Keep an encrypted copy on this device, so I can view it again in Settings (not for shared computers).
        </label>
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Restore account'}
          </Button>
          {busy && <span className="spinner" aria-hidden="true" />}
        </div>
        <p className="field__hint">
          Your key never leaves this device. It's used here to sign a one-time sign-in message; only that signature is
          sent.
        </p>
      </form>
    </Panel>
  );
}
