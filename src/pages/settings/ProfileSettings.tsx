import { useState, type FormEvent } from 'react';
import { cleanBio, cleanDisplayName, LIMITS } from '../../../supabase/functions/_shared/rules.ts';
import { AvatarPicker } from '../../components/account/AvatarPicker';
import { HeaderPicker } from '../../components/account/HeaderPicker';
import { Button } from '../../components/Button';
import { TextAreaField, TextField } from '../../components/Field';
import { Panel } from '../../components/Panel';
import { AccountError, type Account } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { prepareAvatar, prepareHeader } from '../../lib/identity/avatar';

/** Display name, bio, picture and header image. */
export function ProfileSettings({ account }: { account: Account }) {
  const { api, setAccount } = useAccount();
  const [displayName, setDisplayName] = useState(account.display_name ?? '');
  const [bio, setBio] = useState(account.bio ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [headerFile, setHeaderFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ displayName?: string; bio?: string }>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!api) return null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const dn = cleanDisplayName(displayName);
    const b = cleanBio(bio);
    setErrors({ displayName: dn.ok ? undefined : dn.error, bio: b.ok ? undefined : b.error });
    if (!dn.ok || !b.ok) return;
    setBusy(true);
    setMessage(null);
    try {
      let next: Account = account;
      if (dn.value !== account.display_name || b.value !== account.bio) {
        await api.updateProfile(account.id, { display_name: dn.value, bio: b.value });
        next = { ...next, display_name: dn.value, bio: b.value };
      }
      if (file) {
        const path = await api.setAvatar(account.id, account.avatar_path, await prepareAvatar(file));
        next = { ...next, avatar_path: path };
        setFile(null);
      }
      if (headerFile) {
        const path = await api.setHeader(account.id, account.header_path, await prepareHeader(headerFile));
        next = { ...next, header_path: path };
        setHeaderFile(null);
      }
      setAccount(next);
      setDisplayName(next.display_name ?? '');
      setBio(next.bio ?? '');
      setMessage({ ok: true, text: 'Profile saved.' });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof AccountError ? err.message : 'Could not save. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  const removeImage = async (which: 'picture' | 'header') => {
    setBusy(true);
    setMessage(null);
    try {
      if (which === 'picture') {
        await api.setAvatar(account.id, account.avatar_path, null);
        setAccount({ ...account, avatar_path: null });
        setMessage({ ok: true, text: 'Picture removed.' });
      } else {
        await api.setHeader(account.id, account.header_path, null);
        setAccount({ ...account, header_path: null });
        setMessage({ ok: true, text: 'Header image removed.' });
      }
    } catch (err) {
      setMessage({ ok: false, text: err instanceof AccountError ? err.message : `Could not remove the ${which}.` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Profile">
      <form onSubmit={save} noValidate aria-busy={busy}>
        <TextField
          label="Display name"
          hint="Optional. Shown next to your username."
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          error={errors.displayName}
          maxLength={LIMITS.displayName * 2}
          disabled={busy}
        />
        <TextAreaField
          label="Bio"
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          maxChars={LIMITS.bio}
          error={errors.bio}
          rows={3}
          disabled={busy}
        />
        <AvatarPicker
          file={file}
          onChange={setFile}
          name={displayName || account.username}
          currentPath={account.avatar_path}
          disabled={busy}
        />
        <HeaderPicker file={headerFile} onChange={setHeaderFile} currentPath={account.header_path} disabled={busy} />
        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save profile'}
          </Button>
          {account.avatar_path && !file && (
            <Button onClick={() => removeImage('picture')} disabled={busy}>
              Remove picture
            </Button>
          )}
          {account.header_path && !headerFile && (
            <Button onClick={() => removeImage('header')} disabled={busy}>
              Remove header
            </Button>
          )}
        </div>
        {message && (
          <p className={message.ok ? 'field__status' : 'field__error'} role={message.ok ? 'status' : 'alert'}>
            {message.text}
          </p>
        )}
      </form>
    </Panel>
  );
}
