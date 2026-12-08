-- SociaLite: hearts on comments.
--
--   * Any member can heart a comment they can see, once; pressing it again
--     takes the heart back. Like post likes, a heart is written as the caller
--     and only on a visible comment, so blocks, private accounts, suspensions
--     and deleted or removed comments are all covered by the comments rules.
--   * comments.like_count is kept by the database.
--   * The comment's author gets a "liked your comment" notification
--     (never for your own comment, never across a block), taken back on un-heart.
--   * Spam limit: 300 comment hearts an hour, like post likes.
--   * post_comments() now also returns like_count and liked_by_me.

-- ---------------------------------------------------------------------------
-- The count on each comment
-- ---------------------------------------------------------------------------

alter table public.comments add column like_count integer not null default 0;
grant select (like_count) on public.comments to anon, authenticated;

-- ---------------------------------------------------------------------------
-- The hearts
-- ---------------------------------------------------------------------------

create table public.comment_likes (
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  comment_id uuid not null references public.comments (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, comment_id)
);

comment on table public.comment_likes is
  'Hearts on comments. One per member per comment, written as the caller.';

create index comment_likes_comment_idx on public.comment_likes (comment_id);
create index comment_likes_user_time_idx on public.comment_likes (user_id, created_at desc);

revoke all on public.comment_likes from anon, authenticated;
grant select (user_id, comment_id, created_at) on public.comment_likes to anon, authenticated;
grant insert (comment_id) on public.comment_likes to authenticated;
grant delete on public.comment_likes to authenticated;

alter table public.comment_likes enable row level security;

create policy "Comment hearts are visible when their comment is"
  on public.comment_likes for select
  to anon, authenticated
  using (exists (select 1 from public.comments c where c.id = comment_id));

create policy "Members heart visible comments as themselves"
  on public.comment_likes for insert
  to authenticated
  with check (user_id = (select auth.uid())
              and (select public.is_active_member())
              and exists (select 1 from public.comments c where c.id = comment_id));

create policy "Members remove their own comment hearts"
  on public.comment_likes for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Spam limit, counter and notification
-- ---------------------------------------------------------------------------

create or replace function private.comment_likes_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.comment_likes l
      where l.user_id = new.user_id and l.created_at > now() - interval '1 hour') >= 300 then
    raise exception 'rate_limited' using detail = 'likes';
  end if;
  return new;
end
$$;

create trigger comment_likes_rate_limit
  before insert on public.comment_likes
  for each row execute function private.comment_likes_rate_limit();

create or replace function private.comment_likes_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.comments set like_count = like_count + 1 where id = new.comment_id;
  else
    update public.comments set like_count = greatest(like_count - 1, 0) where id = old.comment_id;
  end if;
  return null;
end
$$;

create trigger comment_likes_count
  after insert or delete on public.comment_likes
  for each row execute function private.comment_likes_count();

alter table public.notifications drop constraint notifications_type;
alter table public.notifications add constraint notifications_type check (
  type in ('follow', 'like', 'comment', 'reply', 'repost', 'quote', 'message', 'group_added', 'group_removed',
           'follow_request', 'follow_accepted', 'comment_like'));

create or replace function private.comment_likes_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify(c.author_id, new.user_id, 'comment_like', c.post_id, c.id)
    from public.comments c where c.id = new.comment_id;
  else
    delete from public.notifications
    where type = 'comment_like' and actor_id = old.user_id and comment_id = old.comment_id;
  end if;
  return null;
end
$$;

create trigger comment_likes_notify
  after insert or delete on public.comment_likes
  for each row execute function private.comment_likes_notify();

-- ---------------------------------------------------------------------------
-- Reading comments: now with the heart count and whether you hearted it.
-- (The return type changes, so the function is replaced, not altered.)
-- ---------------------------------------------------------------------------

drop function public.post_comments(uuid, uuid, timestamptz, uuid, integer);

create function public.post_comments(
  p_post_id uuid,
  p_parent_id uuid default null,
  p_after_time timestamptz default null,
  p_after_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, post_id uuid, parent_id uuid, body text, created_at timestamptz, edited_at timestamptz,
  reply_count integer, author_id uuid, author_username text, author_display_name text, author_avatar_path text,
  like_count integer, liked_by_me boolean
)
language sql
stable
set search_path = ''
as $$
  select c.id, c.post_id, c.parent_id, c.body, c.created_at, c.edited_at, c.reply_count,
         pr.id, pr.username::text, pr.display_name, pr.avatar_path,
         c.like_count,
         exists (select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = (select auth.uid()))
  from public.comments c
  join public.profiles pr on pr.id = c.author_id
  where c.post_id = p_post_id
    and c.parent_id is not distinct from p_parent_id
    and (p_after_time is null
         or (c.created_at, c.id) > (p_after_time, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  order by c.created_at, c.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

revoke execute on function public.post_comments(uuid, uuid, timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.post_comments(uuid, uuid, timestamptz, uuid, integer) to anon, authenticated;
revoke execute on function
  private.comment_likes_rate_limit(),
  private.comment_likes_count(),
  private.comment_likes_notify()
from public, anon, authenticated;
