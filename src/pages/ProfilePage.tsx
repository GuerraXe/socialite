import { ButtonLink } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import { ProfileView } from './profile/ProfileView';

/** Your own profile, exactly as others see it, with an Edit profile button. */
export function ProfilePage() {
  const { state, reload } = useAccount();
  return (
    <>
      <PageHeader title="Profile" intro="Your profile, as everyone else sees it." />
      {state.status === 'loading' && <LoadingState label="Checking whether you're signed in…" />}
      {state.status === 'error' && <ErrorState onRetry={reload}>{state.message}</ErrorState>}
      {(state.status === 'signed-out' || state.status === 'unavailable') && (
        <EmptyState
          title="You're not signed in"
          action={<ButtonLink to="/account" variant="primary">Sign in or join</ButtonLink>}
        >
          Your profile appears here once you have an account. You can still read everyone else's.
        </EmptyState>
      )}
      {state.status === 'needs-profile' && (
        <EmptyState
          title="Your sign-up didn't finish"
          action={<ButtonLink to="/account" variant="primary">Finish or start again</ButtonLink>}
        />
      )}
      {state.status === 'ready' && <ProfileView key={state.account.username} username={state.account.username} />}
    </>
  );
}
