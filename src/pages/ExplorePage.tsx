import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader';
import { LinkTabs } from '../components/social/LinkTabs';
import { MemberRow } from '../components/social/MemberRow';
import { PagedList } from '../components/social/PagedList';
import { PostList } from '../components/social/PostList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import type { MemberSummary } from '../lib/social/api';
import { memberSearchText, SEARCH_MAX, searchWords } from '../lib/social/search';
import { useSocial } from '../lib/social/SocialProvider';
import { usePaged } from '../lib/social/usePaged';

type Tab = 'posts' | 'people' | 'popular' | 'search';

const INTRO: Record<Exclude<Tab, 'search'>, string> = {
  posts: 'The newest public posts from everyone, newest first.',
  people: 'Everyone on SociaLite, newest members first.',
  popular:
    'Accounts sorted by one thing only: how many followers they have. The number is shown next to each account. Nothing else is counted, and nothing is tailored to you.',
};

/** How many matching people show before "Show all". */
const PEOPLE_PREVIEW = 5;

/** Discover posts and people. No recommendations: every list's order is stated on screen. */
export function ExplorePage() {
  const social = useSocial();
  const [params] = useSearchParams();
  const raw = params.get('tab');
  const query = (params.get('q') ?? '').slice(0, SEARCH_MAX);
  const tab: Tab = raw === 'search' && query.trim() ? 'search' : raw === 'people' || raw === 'popular' ? raw : 'posts';

  const posts = usePaged(social && tab === 'posts' ? 'explore:posts' : null, (c) => social!.publicFeed(c));
  const people = usePaged(social && tab === 'people' ? 'explore:people' : null, (c) => social!.newestMembers(c));
  const popular = usePaged(social && tab === 'popular' ? 'explore:popular' : null, (c) => social!.popularMembers(c));

  return (
    <>
      <PageHeader title="Explore" intro="Find people and posts across SociaLite." />
      <div className="stack">
        <SearchForm initial={tab === 'search' ? query : ''} />
        <LinkTabs
          label="What to explore"
          current={tab}
          tabs={[
            { id: 'posts', to: '/explore', label: 'Recent posts' },
            { id: 'people', to: '/explore?tab=people', label: 'New members' },
            { id: 'popular', to: '/explore?tab=popular', label: 'Most followed' },
            ...(tab === 'search' ? [{ id: 'search' as const, to: `/explore?tab=search&q=${encodeURIComponent(query)}`, label: 'Search results' }] : []),
          ]}
        />
        {tab !== 'search' && <p className="muted explore__intro">{INTRO[tab]}</p>}
        {!social ? (
          <ErrorState title="Explore is not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>
        ) : tab === 'search' ? (
          <SearchResults query={query} />
        ) : tab === 'posts' ? (
          <PostList list={posts} label="Recent posts" empty={<EmptyState title="No posts yet" />} />
        ) : tab === 'people' ? (
          <PagedList list={people} label="New members" loadingLabel="Loading people…" moreLabel="Show more" empty={<EmptyState title="No members yet" />}>
            {(m) => <MemberRow key={m.id} member={m} note={`joined ${new Date(m.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`} />}
          </PagedList>
        ) : (
          <PagedList
            list={popular}
            label="Most followed accounts"
            loadingLabel="Loading accounts…"
            moreLabel="Show more"
            empty={<EmptyState title="Nobody has followers yet">Accounts appear here once someone follows them.</EmptyState>}
          >
            {(m) => <MemberRow key={m.id} member={m} />}
          </PagedList>
        )}
      </div>
    </>
  );
}

/** The search box. Searching changes the address, so results can be shared, refreshed and gone back to. */
function SearchForm({ initial }: { initial: string }) {
  const navigate = useNavigate();
  const [text, setText] = useState(initial);
  const id = useId();
  // Following a #hashtag link while on this page puts the tag in the box.
  useEffect(() => setText(initial), [initial]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (q) navigate(`/explore?tab=search&q=${encodeURIComponent(q)}`);
  }

  return (
    <form role="search" className="search-form" onSubmit={onSubmit}>
      <label htmlFor={id} className="visually-hidden">
        Search people and posts
      </label>
      <span className="search-form__icon" aria-hidden="true">
        <Icon name="search" />
      </span>
      <input
        id={id}
        className="input search-form__input"
        type="search"
        placeholder="Search people, posts or #tags"
        maxLength={SEARCH_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoComplete="off"
        enterKeyHint="search"
      />
      <Button type="submit" variant="primary">
        Search
      </Button>
    </form>
  );
}

type PeopleState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; items: MemberSummary[] };

function SearchResults({ query }: { query: string }) {
  const social = useSocial()!;
  const words = searchWords(query);
  const nameText = memberSearchText(query);
  const isTag = /^#/.test(query.trim());

  const [peopleState, setPeople] = useState<PeopleState>({ status: 'loading' });
  const [showAll, setShowAll] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setShowAll(false);
    if (!nameText || isTag) {
      setPeople({ status: 'ready', items: [] });
      return;
    }
    setPeople({ status: 'loading' });
    social.searchMembers(nameText).then(
      (items) => live && setPeople({ status: 'ready', items }),
      () => live && setPeople({ status: 'error' }),
    );
    return () => {
      live = false;
    };
  }, [social, nameText, isTag, attempt]);

  const posts = usePaged(words.length ? `search:posts:${words.join(' ')}` : null, (c) => social.searchPosts(query, c));

  const shownPeople = peopleState.status === 'ready' ? (showAll ? peopleState.items : peopleState.items.slice(0, PEOPLE_PREVIEW)) : [];

  return (
    <div className="stack search-results">
      <p className="muted explore__intro" role="status">
        Results for <strong>“{query.trim()}”</strong>.{' '}
        {isTag
          ? 'Posts with this tag (or the word), newest first.'
          : 'People whose username or name contains it (people you follow first, then exact usernames, then by followers), and posts containing every word, newest first.'}
      </p>

      {!isTag && (
        <section aria-labelledby="search-people" className="stack">
          <h2 id="search-people" className="section-title">
            People
          </h2>
          {peopleState.status === 'loading' ? (
            <LoadingState label="Searching people…" />
          ) : peopleState.status === 'error' ? (
            <ErrorState title="Couldn't search people" onRetry={() => setAttempt((n) => n + 1)}>
              Check your connection and try again.
            </ErrorState>
          ) : peopleState.items.length === 0 ? (
            <p className="muted">Nobody's username or name contains “{nameText}”.</p>
          ) : (
            <>
              <ul className="paged__list" aria-label="People found">
                {shownPeople.map((m) => (
                  <MemberRow
                    key={m.id}
                    member={m}
                    note={[m.followed_by_me && 'you follow them', m.is_private && 'private account'].filter(Boolean).join(' · ') || undefined}
                  />
                ))}
              </ul>
              {!showAll && peopleState.items.length > PEOPLE_PREVIEW && (
                <Button onClick={() => setShowAll(true)}>
                  Show all {peopleState.items.length === 50 ? '50+' : peopleState.items.length} people
                </Button>
              )}
              {showAll && peopleState.items.length === 50 && (
                <p className="muted">Showing the first 50. Type more of the name to narrow it down.</p>
              )}
            </>
          )}
        </section>
      )}

      <section aria-labelledby="search-posts" className="stack">
        <h2 id="search-posts" className="section-title">
          Posts
        </h2>
        {words.length === 0 ? (
          <p className="muted">Type a word to search posts.</p>
        ) : (
          <PostList
            list={posts}
            label="Posts found"
            empty={
              <EmptyState title="No posts found">
                No posts contain {words.length > 1 ? 'all of ' : ''}“{words.join(' ')}”. Words match from the start, so
                “paint” finds “painting” but “int” doesn't.
              </EmptyState>
            }
          />
        )}
      </section>
    </div>
  );
}
