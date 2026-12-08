import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { useInbox } from '../../lib/inbox/InboxProvider';
import { Button } from '../Button';

/** "Message" on someone's profile: opens (or starts) your private chat with them. Members only. */
export function MessageButton({ userId, username }: { userId: string; username: string }) {
  const { state } = useAccount();
  const { api } = useInbox();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!api || state.status !== 'ready' || state.account.suspended || state.userId === userId) return null;

  return (
    <span className="message-button">
      <Button
        size="small"
        disabled={busy}
        aria-label={`Message @${username}`}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            navigate(`/messages/${await api.startDirect(userId)}`);
          } catch (err) {
            setError(err instanceof AccountError ? err.message : 'Could not open the chat. Try again.');
            setBusy(false);
          }
        }}
      >
        {busy ? 'Opening…' : 'Message'}
      </Button>
      {error && (
        <span className="field__error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
