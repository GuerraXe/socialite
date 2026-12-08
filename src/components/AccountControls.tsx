import { Link } from 'react-router';
import { useAccount } from '../lib/account/AccountProvider';
import { useSignOut } from '../lib/account/useSignOut';
import { Avatar } from './account/Avatar';
import { Button, ButtonLink } from './Button';
import { Icon } from './Icon';

/** Sign-in / sign-out area at the bottom of the sidebar. */
export function AccountControls() {
  const { state } = useAccount();
  const { signOut, error, busy } = useSignOut();

  if (state.status === 'loading') {
    return <p className="account-card__status" role="status">Checking sign-in…</p>;
  }

  if (state.status === 'ready') {
    const { account } = state;
    return (
      <div className="account-card">
        <Link to="/profile" className="account-card__who">
          <Avatar path={account.avatar_path} name={account.display_name ?? account.username} size={32} />
          <span>
            <span className="account-card__label">Signed in as</span>
            <span className="account-card__username">@{account.username}</span>
          </span>
        </Link>
        <Button onClick={signOut} size="small" disabled={busy}>
          <Icon name="signOut" /> Sign out
        </Button>
        {error && <p className="field__error" role="alert">{error}</p>}
      </div>
    );
  }

  if (state.status === 'needs-profile') {
    return (
      <div className="account-card">
        <p className="account-card__status">Your sign-up didn't finish.</p>
        <ButtonLink to="/account" variant="primary" block>
          Finish signing up
        </ButtonLink>
      </div>
    );
  }

  return (
    <div className="account-card">
      <p className="account-card__status">
        {state.status === 'unavailable' ? 'Accounts need a Supabase connection.' : 'You are browsing as a guest.'}
      </p>
      <ButtonLink to="/account" variant="primary" block>
        <Icon name="signIn" /> Sign in or join
      </ButtonLink>
    </div>
  );
}
