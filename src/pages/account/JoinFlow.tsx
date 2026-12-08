import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import { cleanBio, cleanDisplayName, LIMITS, normalizeUsername, usernameFormatError } from '../../../supabase/functions/_shared/rules.ts';
import { AvatarPicker } from '../../components/account/AvatarPicker';
import { RecoveryKeyView } from '../../components/account/RecoveryKeyView';
import { Turnstile } from '../../components/account/Turnstile';
import { UsernameField, useUsernameCheck } from '../../components/account/UsernameField';
import { Button } from '../../components/Button';
import { TextAreaField, TextField } from '../../components/Field';
import { Panel } from '../../components/Panel';
import { AccountError, type Account } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { turnstileSiteKey } from '../../lib/config';
import { prepareAvatar } from '../../lib/identity/avatar';
import { generateRecoveryPhrase } from '../../lib/identity/recovery';

const LEAVE_WARNING =
  "You haven't confirmed saving your recovery key. Without it you can't get back into your account on another device, or on this one after signing out. Leave anyway?";

/**
 * Create an account: username (+ optional name, picture, bio) → Create Account
 * → save the recovery key. Stays on screen while the account state changes
 * underneath (the Account page pins it through the "signup" flow).
 */
export function JoinFlow({ siteKey = turnstileSiteKey }: { siteKey?: string | null }) {
  const { api, vault, setFlow, setAccount } = useAccount();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [botToken, setBotToken] = useState<string | null>(null);
  const [botKey, setBotKey] = useState(0);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usernameError, setUsernameError] = useState<string | undefined>();
  const [fieldErrors, setFieldErrors] = useState<{ displayName?: string; bio?: string }>({});

  // Kept between attempts, so retrying with another username reuses the same new sign-in.
  const [phrase, setPhrase] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);

  const [created, setCreated] = useState<Account | null>(null);
  const [avatarWarning, setAvatarWarning] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [keepCopy, setKeepCopy] = useState(false);
  const [finished, setFinished] = useState(false);

  const check = useUsernameCheck(username);
  const onRecoveryStep = Boolean(created && phrase) && !finished;

  // Release the Account page when this flow goes away.
  useEffect(() => () => setFlow(null), [setFlow]);

  // Warn before closing the tab or navigating away from an unsaved recovery key.
  useEffect(() => {
    if (!onRecoveryStep) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [onRecoveryStep]);
  // Read at navigation time, so finishing can switch it off right before leaving.
  const guardLeaving = useRef(false);
  guardLeaving.current = onRecoveryStep;
  const blocker = useBlocker(() => guardLeaving.current);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(LEAVE_WARNING)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  if (!api) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!api) return;
    setError(null);
    setUsernameError(undefined);

    const name = normalizeUsername(username);
    const formatProblem = usernameFormatError(name);
    const dn = cleanDisplayName(displayName);
    const b = cleanBio(bio);
    setFieldErrors({ displayName: dn.ok ? undefined : dn.error, bio: b.ok ? undefined : b.error });
    if (formatProblem) setUsernameError(formatProblem);
    if (formatProblem || !dn.ok || !b.ok) return;
    if (check.state === 'checked' && check.status !== 'available') return; // the field already says why
    if (siteKey && !botToken) {
      setError('Please complete the "are you human" check below.');
      return;
    }

    setFlow('signup');
    let currentPhrase = phrase;
    let currentUser = userId;
    try {
      if (!currentPhrase || !currentUser) {
        setBusy('Creating your recovery key…');
        currentPhrase = generateRecoveryPhrase();
        setBusy('Signing in…');
        currentUser = (await api.signInWithPhrase(currentPhrase)).userId;
        setPhrase(currentPhrase);
        setUserId(currentUser);
      }

      setBusy('Creating your profile…');
      let account = await api.createProfile({
        username: name,
        displayName: dn.value,
        bio: b.value,
        turnstileToken: botToken,
      });

      if (avatarFile) {
        setBusy('Uploading your picture…');
        try {
          const path = await api.setAvatar(currentUser, null, await prepareAvatar(avatarFile));
          account = { ...account, avatar_path: path };
        } catch {
          setAvatarWarning("Your account was created, but the picture couldn't be uploaded. You can add it later in Settings.");
        }
      }
      setAccount(account);
      setCreated(account);
    } catch (err) {
      const accountError = err instanceof AccountError ? err : new AccountError('server_error');
      if (accountError.code.startsWith('username_')) setUsernameError(accountError.message);
      else setError(accountError.message);
      // A bot-check token works once; get a fresh one for the next try.
      setBotToken(null);
      setBotKey((k) => k + 1);
      // Nothing was created yet, so nothing needs to stay pinned on screen.
      if (!currentUser) setFlow(null);
    } finally {
      setBusy(null);
    }
  }

  async function finish() {
    if (!api || !created || !phrase) return;
    setBusy('Saving…');
    setError(null);
    try {
      setAccount(await api.confirmRecoverySaved());
      if (keepCopy) await vault.save(created.id, phrase);
      guardLeaving.current = false;
      setFinished(true);
      setFlow(null);
      navigate('/profile');
    } catch {
      setError('Could not save that. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  }

  if (created && phrase) {
    return (
      <div className="stack">
        <Panel title="Step 2 of 2 · Save your recovery key">
          <div className="stack">
            <p>
              <strong>Welcome, @{created.username}!</strong> SociaLite has no email or password. Instead, these 24 words
              are your <strong>recovery key</strong>. You stay signed in on this device, and you'll need the key to sign in
              anywhere else.
            </p>
            <ul>
              <li>Download the file, or write the words down in order, and keep them somewhere safe.</li>
              <li>Anyone who has these words can sign in as you. Never share them; SociaLite will never ask for them.</li>
              <li>
                <strong>Nobody can reset them for you, not even the site owner.</strong> If you lose them and are signed
                out everywhere, the account is gone for good.
              </li>
            </ul>
            {avatarWarning && (
              <p className="notice" role="status">
                {avatarWarning}
              </p>
            )}
            <RecoveryKeyView phrase={phrase} username={created.username} />
            <label className="choice">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              I have saved my recovery key (downloaded the file, or written down all 24 words in order).
            </label>
            <label className="choice">
              <input type="checkbox" checked={keepCopy} onChange={(e) => setKeepCopy(e.target.checked)} />
              Also keep an encrypted copy on this device, so I can view it again in Settings.
            </label>
            <p className="field__hint">
              Off by default. The copy is encrypted and erased when you sign out, but anyone using this browser while
              you're signed in could view it. Don't turn this on for a shared computer.
            </p>
            {error && (
              <p className="field__error" role="alert">
                {error}
              </p>
            )}
            <div className="form-actions">
              <Button variant="primary" onClick={finish} disabled={!confirmed || Boolean(busy)}>
                {busy ?? 'Continue to SociaLite'}
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    );
  }

  const nameForAvatar = displayName.trim() || normalizeUsername(username);
  return (
    <Panel title="Step 1 of 2 · Create your account">
      <form onSubmit={submit} noValidate aria-busy={Boolean(busy)}>
        <UsernameField
          value={username}
          onChange={(v) => {
            setUsername(v);
            setUsernameError(undefined);
          }}
          check={check} error={usernameError} disabled={Boolean(busy)} />
        <TextField
          label="Display name (optional)"
          hint="Shown next to your username. You can use spaces, capitals and emoji."
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          error={fieldErrors.displayName}
          maxLength={LIMITS.displayName * 2}
          autoComplete="nickname"
          disabled={Boolean(busy)}
        />
        <AvatarPicker file={avatarFile} onChange={setAvatarFile} name={nameForAvatar} disabled={Boolean(busy)} />
        <TextAreaField
          label="Bio (optional)"
          hint="A few words about you."
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          maxChars={LIMITS.bio}
          error={fieldErrors.bio}
          rows={3}
          disabled={Boolean(busy)}
        />
        {siteKey && (
          <div className="field">
            <Turnstile key={botKey} siteKey={siteKey} onToken={setBotToken} />
          </div>
        )}
        <p className="field__hint">
          No email or password needed. Next, you'll get a 24-word recovery key: the only way to sign in on another device.
        </p>
        <p className="field__hint">
          By creating an account you agree to the <Link to="/rules">Rules</Link> and confirm you're at least 13. Read how
          your data is handled in <Link to="/privacy">Privacy</Link>.
        </p>
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={Boolean(busy)}>
            {busy ?? 'Create Account'}
          </Button>
          {busy && <span className="spinner" aria-hidden="true" />}
        </div>
      </form>
    </Panel>
  );
}
