import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Composer } from '../components/social/Composer';
import { JoinPrompt } from '../components/social/JoinPrompt';
import { ErrorState, LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import type { Post } from '../lib/social/api';
import { useSocial } from '../lib/social/SocialProvider';

/** #/new writes a post; #/new?quote=<id> quotes one. */
export function CreatePostPage() {
  const { state, reload } = useAccount();
  const social = useSocial();
  const [params] = useSearchParams();
  const quoteId = params.get('quote');

  return (
    <>
      <PageHeader
        title="Create Post"
        intro={quoteId ? 'Share a post with your own words added.' : 'Share something with the people who follow you.'}
      />
      <div className="stack">
        {!social ? (
          <ErrorState title="Posting is not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>
        ) : state.status === 'loading' ? (
          <LoadingState label="Checking whether you're signed in…" />
        ) : state.status === 'error' ? (
          <ErrorState onRetry={reload}>{state.message}</ErrorState>
        ) : state.status !== 'ready' ? (
          <JoinPrompt action="write a post" />
        ) : state.account.suspended ? (
          <ErrorState title="You can't post">This account is suspended.</ErrorState>
        ) : quoteId ? (
          <QuoteComposer userId={state.userId} quoteId={quoteId} />
        ) : (
          <Composer userId={state.userId} />
        )}
      </div>
    </>
  );
}

function QuoteComposer({ userId, quoteId }: { userId: string; quoteId: string }) {
  const social = useSocial()!;
  const [quote, setQuote] = useState<Post | null | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setQuote('loading');
    social.getPost(quoteId).then(
      // Quoting a plain repost quotes the post it reposted.
      (p) => live && setQuote(p?.is_repost ? p.original : p),
      () => live && setQuote('error'),
    );
    return () => {
      live = false;
    };
  }, [social, quoteId, attempt]);

  if (quote === 'loading') return <LoadingState label="Loading the post you're quoting…" />;
  if (quote === 'error') {
    return (
      <ErrorState onRetry={() => setAttempt((a) => a + 1)} title="Could not load the post">
        Check your connection and try again.
      </ErrorState>
    );
  }
  if (!quote) return <ErrorState title="That post is gone">It may have been deleted, so it can't be quoted.</ErrorState>;
  return <Composer userId={userId} quote={quote} />;
}
