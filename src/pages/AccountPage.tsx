import { useState } from 'react';
import { useLocation } from 'react-router';
import { Avatar } from '../components/account/Avatar';
import { ButtonLink } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { Panel } from '../components/Panel';
import { ErrorState, LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import { JoinFlow } from './account/JoinFlow';
import { RestoreFlow } from './account/RestoreFlow';
import { UnfinishedSignIn } from './account/UnfinishedSignIn';

type Tab = 'join' | 'restore';

const NOTICES: Record<string, string> = {
  'signed-out': 'You are signed out of this device.',
  deleted: 'Your account has been deleted.',
  'sign-up-removed': 'The unfinished sign-up was removed. You can start again.',
};

export function AccountPage() {
  const { state, flow, reload } = useAccount();
  const location = useLocation();
  const linkState = location.state as { notice?: string; tab?: Tab } | null;
  const [tab, setTab] = useState<Tab>(linkState?.tab === 'restore' ? 'restore' : 'join');
  const notice = NOTICES[linkState?.notice ?? ''];

  // A sign-up or restore in progress stays on screen while the account state changes.
  const view =
    flow === 'signup' ? 'join' : flow === 'restore' ? 'restore' : state.status === 'signed-out' ? tab : state.status;
  const showTabs = state.status === 'signed-out' && !flow;

  return (
    <>
      <PageHeader
        title={state.status === 'ready' && !flow ? 'Your account' : 'Sign in or join'}
        intro={showTabs ? 'No email address. No password. Just a username and a recovery key that only you hold.' : undefined}
      />
      <div className="stack">
        {notice && showTabs && (
          <p className="notice notice--success" role="status">
            {notice}
          </p>
        )}
        {showTabs ? (
          <div className="tabs" role="tablist" aria-label="Choose how to continue">
            <button
              type="button"
              role="tab"
              id="tab-join"
              aria-selected={tab === 'join'}
              aria-controls="tabpanel-account"
              className="tabs__tab"
              onClick={() => setTab('join')}
            >
              Create account
            </button>
            <button
              type="button"
              role="tab"
              id="tab-restore"
              aria-selected={tab === 'restore'}
              aria-controls="tabpanel-account"
              className="tabs__tab"
              onClick={() => setTab('restore')}
            >
              Restore account
            </button>
          </div>
        ) : null}
        <div id="tabpanel-account" role={showTabs ? 'tabpanel' : undefined} aria-labelledby={showTabs ? `tab-${tab}` : undefined}>
          {view === 'join' ? <JoinFlow /> : null}
          {view === 'restore' ? <RestoreFlow /> : null}
          {view === 'needs-profile' ? <UnfinishedSignIn /> : null}
          {view === 'ready' && state.status === 'ready' ? <SignedIn /> : null}
          {view === 'loading' ? <LoadingState label="Checking whether you're signed in…" /> : null}
          {view === 'error' && state.status === 'error' ? <ErrorState onRetry={reload}>{state.message}</ErrorState> : null}
          {view === 'unavailable' ? (
            <ErrorState title="Accounts are not available">
              This copy of SociaLite is not connected to Supabase yet, so accounts can't be created or restored. See the
              README, section 2.
            </ErrorState>
          ) : null}
        </div>
      </div>
    </>
  );
}

function SignedIn() {
  const { state } = useAccount();
  if (state.status !== 'ready') return null;
  const { account } = state;
  return (
    <Panel title="Signed in">
      <div className="profile-card">
        <Avatar path={account.avatar_path} name={account.display_name ?? account.username} size={56} />
        <div>
          <p className="profile-card__name">{account.display_name ?? `@${account.username}`}</p>
          <p className="muted">@{account.username}</p>
        </div>
      </div>
      <p>You stay signed in on this device until you sign out.</p>
      <div className="form-actions">
        <ButtonLink to="/profile" variant="primary">
          View your profile
        </ButtonLink>
        <ButtonLink to="/settings">Account settings</ButtonLink>
      </div>
    </Panel>
  );
}
