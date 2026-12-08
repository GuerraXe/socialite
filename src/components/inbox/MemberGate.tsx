import type { ReactNode } from 'react';
import { useAccount } from '../../lib/account/AccountProvider';
import type { InboxApi } from '../../lib/inbox/api';
import { useInbox } from '../../lib/inbox/InboxProvider';
import { JoinPrompt } from '../social/JoinPrompt';
import { ErrorState, LoadingState } from '../States';

/**
 * Messages and notifications belong to a member, so guests see a "create an
 * account" prompt instead. Renders `children` with the api and the member's id.
 */
export function MemberGate({
  action,
  children,
}: {
  /** "see your messages" → "Create an account to see your messages." */
  action: string;
  children: (api: InboxApi, userId: string) => ReactNode;
}) {
  const { state, reload } = useAccount();
  const { api } = useInbox();
  if (!api) return <ErrorState title="Not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>;
  if (state.status === 'loading') return <LoadingState label="Checking whether you're signed in…" />;
  if (state.status === 'error') return <ErrorState onRetry={reload}>{state.message}</ErrorState>;
  if (state.status !== 'ready') return <JoinPrompt action={action} />;
  return <>{children(api, state.userId)}</>;
}
