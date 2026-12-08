import { useState } from 'react';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { useSafety } from '../../lib/safety/SafetyProvider';
import { Button } from '../Button';

/**
 * "Block" on someone's profile, with a plain explanation before it happens.
 * The block itself is enforced by the database (row rules and triggers),
 * not by hiding things on this page.
 */
export function BlockButton({ userId, username, onBlocked }: { userId: string; username: string; onBlocked: () => void }) {
  const { state } = useAccount();
  const safety = useSafety();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!safety || state.status !== 'ready' || state.userId === userId) return null;

  const block = async () => {
    setBusy(true);
    setError(null);
    try {
      await safety.block(userId);
      onBlocked();
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not block. Try again.');
      setBusy(false);
    }
  };

  if (!confirming) {
    return (
      <Button size="small" variant="ghost" onClick={() => setConfirming(true)}>
        Block
      </Button>
    );
  }
  return (
    <div className="confirm-box" role="group" aria-label={`Block @${username}?`}>
      <p className="confirm-box__title">Block @{username}?</p>
      <ul className="confirm-box__list">
        <li>You won't see each other's profile, posts or comments.</li>
        <li>Neither of you can follow, like, comment on, or message the other. Any follows between you are removed.</li>
        <li>They aren't told. To them, your profile looks like it doesn't exist.</li>
        <li>You can unblock any time in Settings.</li>
      </ul>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <Button size="small" className="button--danger" onClick={block} disabled={busy}>
          {busy ? 'Blocking…' : 'Yes, block'}
        </Button>
        <Button size="small" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
