import type { ReactNode } from 'react';
import type { Post } from '../../lib/social/api';
import type { Paged } from '../../lib/social/usePaged';
import { PagedList } from './PagedList';
import { PostCard } from './PostCard';

/** A paged list of posts. Deleting one of your posts removes it straight away. */
export function PostList({ list, label, empty }: { list: Paged<Post>; label: string; empty: ReactNode }) {
  return (
    <PagedList list={list} label={label} loadingLabel="Loading posts…" empty={empty}>
      {(post) => <PostCard key={post.id} post={post} onDeleted={(id) => list.remove((p) => p.id === id)} />}
    </PagedList>
  );
}
