import { Link } from 'react-router';
import { useAccount } from '../../lib/account/AccountProvider';

/**
 * Shown when a guest tries to do something that needs an account (follow,
 * post...). Browsing never needs one, so this only appears on an action.
 */
export function JoinPrompt({ action, onClose }: { action: string; onClose?: () => void }) {
  const { state } = useAccount();
  const unfinished = state.status === 'needs-profile';
  return (
    <div className="join-prompt" role="status">
      <p className="join-prompt__title">
        {unfinished ? `Finish signing up to ${action}.` : `Create an account to ${action}.`}
      </p>
      {!unfinished && (
        <p className="join-prompt__body">
          Reading SociaLite is open to everyone. Joining takes a username and nothing else: no email, no password.
        </p>
      )}
      <div className="join-prompt__actions">
        <Link to="/account" className="button button--primary button--small">
          {unfinished ? 'Finish signing up' : 'Create an account'}
        </Link>
        {!unfinished && (
          <Link to="/account" state={{ tab: 'restore' }} className="button button--secondary button--small">
            I already have one
          </Link>
        )}
        {onClose && (
          <button type="button" className="button button--ghost button--small" onClick={onClose}>
            Not now
          </button>
        )}
      </div>
    </div>
  );
}
