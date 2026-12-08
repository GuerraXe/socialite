-- Private accounts, follow requests, read receipts, follow-first search, and
-- message alerts moving out of Notifications (owner's request, 2026-12-08).
--
-- * Private accounts (profiles.is_private, off by default): the profile card
--   (name, picture, bio, counts) stays visible, but posts, and everything that
--   hangs off posts (photos, likes, comments, notifications about them), plus
--   follower/following lists, are only visible to the owner and to followers
--   the owner approved. Following a private account sends a follow request.
--   Going public accepts every waiting request.
-- * Private posts can't be reposted or quoted by anyone but their author.
-- * Read receipts: each member's last-read time is shown to the others in a
--   chat as "Seen", unless they turned it off (profiles.read_receipts). Turning
--   it off also hides other people's "Seen" from you, as on other apps.
-- * Messages no longer create notifications: the Messages tab's unread count
--   and an in-app banner announce them instead.
-- * search_members lists accounts you follow first, and says which are private.

-- ===========================================================================
-- 1. New profile settings
-- ===========================================================================

alter table public.profiles
  add column is_private boolean not null default false,
  add column read_receipts boolean not null default true;

-- Whether an account is private is public (so the site can show the lock and
-- "Request to follow"). Read receipts is a private setting (only via my_account).
grant select (is_private) on public.profiles to anon, authenticated;
grant update (is_private, read_receipts) on public.profiles to authenticated;

-- ===========================================================================
-- 2. Who can see a member's posts
-- ===========================================================================

-- True when the caller may see this member's posts and follow lists: it's
-- them, the account is public, or the caller is an (approved) follower.
-- Security definer so it can read follows regardless of list-privacy rules;
-- it reveals nothing but a yes/no about the caller's own access.
create or replace function public.can_see_posts_of(p_author uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_author = (select auth.uid())
      or not coalesce((select p.is_private from public.profiles p where p.id = p_author), false)
      or exists (select 1 from public.follows f
                 where f.follower_id = (select auth.uid()) and f.followee_id = p_author)
$$;

drop policy "Posts are public unless deleted or the author is hidden" on public.posts;

-- Likes, comments, photos, reposts and notifications all check "is the post
-- visible?", so this one rule keeps a private account's content private everywhere.
create policy "Posts are visible unless deleted, hidden, or private to non-followers"
  on public.posts for select
  to anon, authenticated
  using (deleted_at is null
         and exists (select 1 from public.profiles p where p.id = author_id)
         and public.can_see_posts_of(author_id));

-- Follow lists: as before, plus a private account's lists are hidden from
-- people it hasn't approved (the counts on the profile stay visible).
drop policy "Follows are public unless a member keeps their lists private" on public.follows;

create policy "Follows are public unless a member keeps their lists private"
  on public.follows for select
  to anon, authenticated
  using (follower_id = (select auth.uid())
         or followee_id = (select auth.uid())
         or (exists (select 1 from public.profiles p where p.id = follower_id and p.show_follow_lists)
             and exists (select 1 from public.profiles p where p.id = followee_id and p.show_follow_lists)
             and public.can_see_posts_of(follower_id)
             and public.can_see_posts_of(followee_id)));

-- Following a private account directly is refused: it needs a request.
drop policy "Members follow as themselves, and only visible members" on public.follows;

create policy "Members follow public, visible members as themselves"
  on public.follows for insert
  to authenticated
  with check (follower_id = (select auth.uid())
              and (select public.is_active_member())
              and exists (select 1 from public.profiles p where p.id = followee_id and not p.is_private));

-- A private post can only be reposted or quoted by its own author.
create or replace function private.posts_check_private_repost()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.repost_of_id is not null and exists (
       select 1 from public.posts o join public.profiles p on p.id = o.author_id
       where o.id = new.repost_of_id and p.is_private and o.author_id <> new.author_id) then
    raise exception 'not_allowed' using detail = 'private_post';
  end if;
  return new;
end
$$;

create trigger posts_check_private_repost
  before insert on public.posts
  for each row execute function private.posts_check_private_repost();

-- ===========================================================================
-- 3. Follow requests
-- ===========================================================================

create table public.follow_requests (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  target_id    uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (requester_id, target_id),
  constraint follow_requests_not_self check (requester_id <> target_id)
);

create index follow_requests_target_idx on public.follow_requests (target_id, created_at desc);

revoke all on public.follow_requests from anon, authenticated;
-- Members see the requests they sent and the ones sent to them. Changes only
-- go through the functions below.
grant select (requester_id, target_id, created_at) on public.follow_requests to authenticated;

alter table public.follow_requests enable row level security;

create policy "Members see their own follow requests, sent and received"
  on public.follow_requests for select
  to authenticated
  using (requester_id = (select auth.uid()) or target_id = (select auth.uid()));

alter table public.notifications drop constraint notifications_type;
alter table public.notifications add constraint notifications_type check (
  type in ('follow', 'like', 'comment', 'reply', 'repost', 'quote', 'message', 'group_added', 'group_removed',
           'follow_request', 'follow_accepted'));

-- Turns a waiting request into a follow (used by accepting, and by going public).
create or replace function private.accept_follow_request(p_requester uuid, p_target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.follow_requests where requester_id = p_requester and target_id = p_target;
  if not found then
    return;
  end if;
  delete from public.notifications
  where type = 'follow_request' and recipient_id = p_target and actor_id = p_requester;
  if exists (select 1 from public.profiles where id = p_requester and suspended_at is null)
     and not private.blocked_between(p_requester, p_target) then
    insert into public.follows (follower_id, followee_id) values (p_requester, p_target)
    on conflict do nothing;
    perform private.notify(p_requester, p_target, 'follow_accepted');
  end if;
end
$$;

-- Follow someone: straight away if their account is public, as a request if
-- it's private. Returns 'following' or 'requested'.
create or replace function public.follow_member(p_target uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  target_private boolean;
begin
  if me is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() or p_target = me then
    raise exception 'not_allowed';
  end if;
  select p.is_private into target_private
  from public.profiles p
  where p.id = p_target and p.suspended_at is null and not private.blocked_between(me, p_target);
  if not found then
    raise exception 'not_allowed';
  end if;
  if exists (select 1 from public.follows where follower_id = me and followee_id = p_target) then
    return 'following';
  end if;
  if not target_private then
    -- The follows triggers apply the spam limit and send the notification.
    insert into public.follows (follower_id, followee_id) values (me, p_target);
    return 'following';
  end if;
  if exists (select 1 from public.follow_requests where requester_id = me and target_id = p_target) then
    return 'requested';
  end if;
  -- Requests share the follow spam limit (they're cleared when answered, so this is generous).
  if (select count(*) from public.follow_requests r
      where r.requester_id = me and r.created_at > now() - interval '1 hour')
     + (select count(*) from public.follows f
        where f.follower_id = me and f.created_at > now() - interval '1 hour')
     >= private.limit_for(me, 100, 30) then
    raise exception 'rate_limited' using detail = 'follows';
  end if;
  insert into public.follow_requests (requester_id, target_id) values (me, p_target);
  perform private.notify(p_target, me, 'follow_request');
  return 'requested';
end
$$;

-- Take back a request you sent.
create or replace function public.cancel_follow_request(p_target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  delete from public.follow_requests where requester_id = auth.uid() and target_id = p_target;
  delete from public.notifications
  where type = 'follow_request' and recipient_id = p_target and actor_id = auth.uid();
end
$$;

-- Accept or decline a request sent to you.
create or replace function public.answer_follow_request(p_requester uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  if not exists (select 1 from public.follow_requests where requester_id = p_requester and target_id = auth.uid()) then
    raise exception 'not_allowed';
  end if;
  if p_accept then
    perform private.accept_follow_request(p_requester, auth.uid());
  else
    delete from public.follow_requests where requester_id = p_requester and target_id = auth.uid();
    delete from public.notifications
    where type = 'follow_request' and recipient_id = auth.uid() and actor_id = p_requester;
  end if;
end
$$;

-- Requests waiting for the caller's answer, newest first.
create or replace function public.my_follow_requests(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (requester jsonb, requester_id uuid, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select public.person_card(r.requester_id), r.requester_id, r.created_at
  from public.follow_requests r
  join public.profiles p on p.id = r.requester_id and p.suspended_at is null
  where r.target_id = (select auth.uid())
    and not private.blocked_between(r.requester_id, r.target_id)
    and (p_before_time is null
         or (r.created_at, r.requester_id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by r.created_at desc, r.requester_id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Going public accepts everyone who was waiting.
create or replace function private.profiles_went_public()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if old.is_private and not new.is_private then
    for r in select requester_id from public.follow_requests where target_id = new.id loop
      perform private.accept_follow_request(r.requester_id, new.id);
    end loop;
  end if;
  return null;
end
$$;

create trigger profiles_went_public
  after update of is_private on public.profiles
  for each row execute function private.profiles_went_public();

-- A block clears requests both ways (block_user already removes follows).
create or replace function private.blocks_clear_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.follow_requests
  where (requester_id = new.blocker_id and target_id = new.blocked_id)
     or (requester_id = new.blocked_id and target_id = new.blocker_id);
  delete from public.notifications
  where type = 'follow_request'
    and ((recipient_id = new.blocker_id and actor_id = new.blocked_id)
         or (recipient_id = new.blocked_id and actor_id = new.blocker_id));
  return null;
end
$$;

create trigger blocks_clear_requests
  after insert on public.blocks
  for each row execute function private.blocks_clear_requests();

-- ===========================================================================
-- 4. Messages: no more notifications; read receipts
-- ===========================================================================

-- Same as before (last message time, the sender has read up to now), minus
-- the "new messages" notification.
create or replace function private.messages_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations set last_message_at = greatest(last_message_at, new.created_at)
  where id = new.conversation_id;

  update public.conversation_members set last_read_at = greatest(last_read_at, new.created_at)
  where conversation_id = new.conversation_id and user_id = new.sender_id;
  return null;
end
$$;

delete from public.notifications where type = 'message';

-- When the other people in a chat last read it, for "Seen". Only for members
-- of the chat; empty if the caller turned read receipts off; leaves out
-- members who turned them off.
create or replace function public.conversation_read_marks(p_conversation uuid)
returns table (user_id uuid, last_read_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, m.last_read_at
  from public.conversation_members m
  join public.profiles p on p.id = m.user_id
  where m.conversation_id = p_conversation
    and m.user_id <> (select auth.uid())
    and p.read_receipts
    and exists (select 1 from public.conversation_members me
                where me.conversation_id = p_conversation and me.user_id = (select auth.uid()))
    and (select r.read_receipts from public.profiles r where r.id = (select auth.uid()))
    and not private.blocked_between(m.user_id, (select auth.uid()))
$$;

-- ===========================================================================
-- 5. The caller's own account now includes the two new settings
-- ===========================================================================

create or replace function private.account_json(p_user_id uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'id', p.id,
    'username', p.username::text,
    'display_name', p.display_name,
    'bio', p.bio,
    'avatar_path', p.avatar_path,
    'header_path', p.header_path,
    'created_at', p.created_at,
    'username_changed_at', p.username_changed_at,
    'next_username_change_at',
      case when p.username_changed_at is null then null
           else p.username_changed_at + interval '30 days' end,
    'recovery_confirmed_at', p.recovery_confirmed_at,
    'suspended', p.suspended_at is not null,
    'suspension_ends_at', p.suspension_ends_at,
    'suspension_reason', p.suspension_reason,
    'banned', p.banned_at is not null,
    'visible_to_guests', p.visible_to_guests,
    'show_follow_lists', p.show_follow_lists,
    'message_policy', p.message_policy,
    'is_private', p.is_private,
    'read_receipts', p.read_receipts,
    'staff_role', private.staff_role(p.id)
  )
  from public.profiles p
  where p.id = p_user_id
$$;

revoke all on function private.account_json(uuid) from public;

-- ===========================================================================
-- 6. Search: people you follow first; says which accounts are private
-- ===========================================================================

drop function public.search_members(text, integer);

create function public.search_members(
  p_query text,
  p_limit integer default 30
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz,
  is_private boolean, followed_by_me boolean
)
language sql
stable
set search_path = ''
as $$
  with typed as (
    -- Lower-case, without a leading @.
    select lower(btrim(ltrim(btrim(left(coalesce(p_query, ''), 60)), '@'))) as raw
  ), q as (
    -- The same, with LIKE's wildcards (\ % _) made literal.
    select raw, replace(replace(replace(raw, '\', '\\'), '%', '\%'), '_', '\_') as t from typed
  ), mine as (
    select f.followee_id from public.follows f where f.follower_id = (select auth.uid())
  )
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, pr.created_at,
         pr.is_private, pr.id in (select followee_id from mine)
  from public.profiles pr, q
  where q.t <> ''
    and (lower(pr.username::text) like '%' || q.t || '%'
         or lower(coalesce(pr.display_name, '')) like '%' || q.t || '%')
  order by
    (pr.id in (select followee_id from mine)) desc,
    case when lower(pr.username::text) = q.raw then 0
         when lower(pr.username::text) like q.t || '%' then 1
         when lower(coalesce(pr.display_name, '')) like q.t || '%' then 2
         else 3 end,
    pr.follower_count desc,
    pr.username::text
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
$$;

-- ===========================================================================
-- 7. Function privileges
-- ===========================================================================

revoke execute on function
  public.can_see_posts_of(uuid),
  public.follow_member(uuid),
  public.cancel_follow_request(uuid),
  public.answer_follow_request(uuid, boolean),
  public.my_follow_requests(timestamptz, uuid, integer),
  public.conversation_read_marks(uuid),
  public.search_members(text, integer)
from public, anon, authenticated;

-- Used inside the posts and follows rules, which signed-out visitors run too.
grant execute on function public.can_see_posts_of(uuid) to anon, authenticated;
grant execute on function public.search_members(text, integer) to anon, authenticated;

grant execute on function
  public.follow_member(uuid),
  public.cancel_follow_request(uuid),
  public.answer_follow_request(uuid, boolean),
  public.my_follow_requests(timestamptz, uuid, integer),
  public.conversation_read_marks(uuid)
to authenticated;

revoke all on function
  private.posts_check_private_repost(),
  private.accept_follow_request(uuid, uuid),
  private.profiles_went_public(),
  private.blocks_clear_requests()
from public;
