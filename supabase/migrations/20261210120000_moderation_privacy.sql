-- SociaLite, Stage 10: blocking, reporting, moderation, privacy settings and spam limits.
--
-- Rules this file enforces IN THE DATABASE (the website is never trusted, and
-- hiding a button is never the protection):
--
--   Blocking
--   * a block hides each person from the other, in both directions: profiles,
--     posts, comments, follower lists, group messages and notifications;
--   * neither can follow, like, comment on, reply to, repost, quote, message or
--     add the other to a group. Blocking removes follows between them;
--   * only the blocker can see their block list. The blocked person isn't told.
--
--   Reports and moderation
--   * members report posts, comments and profiles. A copy of the content is kept
--     with the report, so moderators can review it even if it is later deleted;
--   * reporters see only their own reports; nobody else learns who reported;
--   * only staff (the `staff` table: moderator or admin) can see reports, remove
--     or restore content, suspend members, decide appeals or read the moderation
--     history. Admins alone can ban, lift bans and manage the team;
--   * staff can't act on themselves, moderators can't act on staff, and admins
--     can't act on other admins;
--   * every decision is written to an append-only moderation history;
--   * members can see decisions about them (never who made them) and appeal each
--     decision once.
--   * moderators can NOT read private messages: no function gives them access.
--
--   Privacy settings (each member's own choice)
--   * visible_to_guests: false hides your profile, posts and comments from
--     signed-out visitors;
--   * show_follow_lists: false hides who you follow and who follows you;
--   * message_policy: who may start a new chat with you or add you to a group
--     (everyone / people you follow / nobody).
--
--   Spam limits
--   * accounts in their first 24 hours get lower hourly limits;
--   * the same post a third time in a day, the same comment a fourth time in an
--     hour, or the same message into a fourth chat in an hour is refused; so is
--     text with too many links;
--   * uploads per member per day are capped in the Storage rules;
--   * sign-ups are limited per network address (stored only as a keyed hash) and
--     site-wide per hour.

-- ===========================================================================
-- 1. Profiles: privacy settings and moderation state
-- ===========================================================================

alter table public.profiles
  add column visible_to_guests boolean not null default true,
  add column show_follow_lists boolean not null default true,
  add column message_policy text not null default 'everyone',
  -- Moderation state. suspended_at (from Stage 2) stays the single "restricted
  -- and hidden" switch every rule already checks; a ban is a suspension with no end.
  add column suspension_ends_at timestamptz,
  add column suspension_reason text,
  add column banned_at timestamptz,
  add constraint profiles_message_policy check (message_policy in ('everyone', 'following', 'nobody')),
  add constraint profiles_ban_is_suspension check (banned_at is null or suspended_at is not null),
  add constraint profiles_suspension_reason_valid
    check (suspension_reason is null or char_length(suspension_reason) between 1 and 500);

-- Whether someone keeps their follow lists private is visible anyway (the list
-- is empty), so the flag itself is public; the website uses it to explain why.
grant select (show_follow_lists) on public.profiles to anon, authenticated;
grant update (visible_to_guests, show_follow_lists, message_policy) on public.profiles to authenticated;

-- ===========================================================================
-- 2. Blocks
-- ===========================================================================

create table public.blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint blocks_not_self check (blocker_id <> blocked_id)
);

comment on table public.blocks is 'Who blocked whom. Read and written only through block_user / unblock_user / my_blocks.';

create index blocks_blocked_idx on public.blocks (blocked_id, blocker_id);

revoke all on public.blocks from anon, authenticated;
alter table public.blocks enable row level security;
-- No policies and no grants: only the functions below touch it.

-- True when either of the two has blocked the other.
create or replace function private.blocked_between(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_a is not null and p_b is not null and exists (
    select 1 from public.blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b) or (b.blocker_id = p_b and b.blocked_id = p_a)
  )
$$;

-- For the row rules: is there a block between the CALLER and this member? It only
-- answers about the caller's own relationships.
create or replace function public.blocked_with_me(p_other uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.blocked_between(auth.uid(), p_other)
$$;

-- Whether p_recipient accepts a NEW chat or group invitation from p_sender.
create or replace function private.accepts_messages_from(p_recipient uuid, p_sender uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case p.message_policy
           when 'everyone' then true
           when 'following' then exists (select 1 from public.follows f
                                         where f.follower_id = p_recipient and f.followee_id = p_sender)
           else false
         end
  from public.profiles p where p.id = p_recipient
$$;

-- ===========================================================================
-- 3. Profile visibility: guests, suspended members and blocks
-- ===========================================================================

drop policy "Profiles are public unless suspended" on public.profiles;

create policy "Guests see active profiles that are open to guests"
  on public.profiles for select
  to anon
  using (suspended_at is null and visible_to_guests);

-- Posts, comments, likes, media and notifications all check "is the author's
-- profile visible?", so this one rule hides a blocked person's content everywhere.
create policy "Members see active profiles, except across a block"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or (suspended_at is null and not public.blocked_with_me(id)));

-- Follows are visible when both members show their lists (and both profiles are
-- visible to the reader). You always see your own follows.
drop policy "Follows are public" on public.follows;

create policy "Follows are public unless a member keeps their lists private"
  on public.follows for select
  to anon, authenticated
  using (follower_id = (select auth.uid())
         or followee_id = (select auth.uid())
         or (exists (select 1 from public.profiles p where p.id = follower_id and p.show_follow_lists)
             and exists (select 1 from public.profiles p where p.id = followee_id and p.show_follow_lists)));

-- ===========================================================================
-- 4. Posts and comments: moderator removal (restorable on appeal)
-- ===========================================================================

-- A removed post or comment also gets deleted_at, so every existing rule hides
-- it. removed_at tells it apart from one the author deleted, so it can be restored.
alter table public.posts
  add column removed_at timestamptz,
  add column removed_by uuid references public.profiles (id) on delete set null,
  add column removal_reason text;

alter table public.comments
  add column removed_at timestamptz,
  add column removed_by uuid references public.profiles (id) on delete set null,
  add column removal_reason text;

-- When moderators remove a post, its files are erased from Storage (public file
-- links can't be hidden). The rows stay for the daily upload limits.
alter table public.post_media add column file_removed_at timestamptz;

drop policy "Media is visible when its post is" on public.post_media;
create policy "Media is visible when its post is and its file still exists"
  on public.post_media for select
  to anon, authenticated
  using (file_removed_at is null and exists (select 1 from public.posts p where p.id = post_id));

-- Counters also count a post or comment back in when it is restored.
create or replace function private.posts_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not new.is_repost then
      update public.profiles set post_count = post_count + 1 where id = new.author_id;
    end if;
  elsif tg_op = 'UPDATE' then
    if not new.is_repost then
      if old.deleted_at is null and new.deleted_at is not null then
        update public.profiles set post_count = greatest(post_count - 1, 0) where id = new.author_id;
      elsif old.deleted_at is not null and new.deleted_at is null then
        update public.profiles set post_count = post_count + 1 where id = new.author_id;
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null and not old.is_repost then
      update public.profiles set post_count = greatest(post_count - 1, 0) where id = old.author_id;
    end if;
  end if;
  return null;
end
$$;

create or replace function private.reposts_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.repost_of_id is not null then
      update public.posts set repost_count = repost_count + 1 where id = new.repost_of_id;
    end if;
  elsif tg_op = 'UPDATE' then
    if new.repost_of_id is not null then
      if old.deleted_at is null and new.deleted_at is not null then
        update public.posts set repost_count = greatest(repost_count - 1, 0) where id = new.repost_of_id;
      elsif old.deleted_at is not null and new.deleted_at is null then
        update public.posts set repost_count = repost_count + 1 where id = new.repost_of_id;
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null and old.repost_of_id is not null then
      update public.posts set repost_count = greatest(repost_count - 1, 0) where id = old.repost_of_id;
    end if;
  end if;
  return null;
end
$$;

create or replace function private.comments_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  delta integer := 0;
  row_ public.comments;
begin
  if tg_op = 'INSERT' then
    delta := 1;
    row_ := new;
  elsif tg_op = 'UPDATE' then
    if old.deleted_at is null and new.deleted_at is not null then
      delta := -1;
    elsif old.deleted_at is not null and new.deleted_at is null then
      delta := 1;
    end if;
    row_ := new;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null then
      delta := -1;
    end if;
    row_ := old;
  end if;
  if delta <> 0 then
    update public.posts set comment_count = greatest(comment_count + delta, 0) where id = row_.post_id;
    if row_.parent_id is not null then
      update public.comments set reply_count = greatest(reply_count + delta, 0) where id = row_.parent_id;
    end if;
  end if;
  return null;
end
$$;

-- ===========================================================================
-- 5. Blocks inside the existing rules: reposts, replies, chats, notifications
-- ===========================================================================

-- A post the caller can act on: not deleted, author not suspended, and no block
-- between the caller and the author.
create or replace function private.post_is_visible(p_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.posts po
    join public.profiles pr on pr.id = po.author_id
    where po.id = p_post_id and po.deleted_at is null and pr.suspended_at is null
      and not private.blocked_between(auth.uid(), po.author_id)
  )
$$;

-- A reply must answer a live top-level comment on the same post, by someone the
-- replier hasn't blocked (and who hasn't blocked them).
create or replace function private.comments_check_parent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent public.comments;
begin
  if new.parent_id is null then
    return new;
  end if;
  select * into parent from public.comments c where c.id = new.parent_id;
  if not found or parent.deleted_at is not null or parent.post_id <> new.post_id or parent.parent_id is not null
     or private.blocked_between(parent.author_id, new.author_id) then
    raise exception 'comment_not_found';
  end if;
  return new;
end
$$;

-- Nobody is notified about their own actions, or by someone on the other side of a block.
create or replace function private.notify(
  p_recipient uuid, p_actor uuid, p_type text,
  p_post uuid default null, p_comment uuid default null, p_conversation uuid default null, p_detail text default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (recipient_id, actor_id, type, post_id, comment_id, conversation_id, detail)
  select p_recipient, p_actor, p_type, p_post, p_comment, p_conversation, p_detail
  where p_recipient is not null and p_recipient <> p_actor
    and not private.blocked_between(p_recipient, p_actor)
$$;

create or replace function private.messages_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations set last_message_at = greatest(last_message_at, new.created_at)
  where id = new.conversation_id;

  -- Whoever writes has obviously read the conversation up to now.
  update public.conversation_members set last_read_at = greatest(last_read_at, new.created_at)
  where conversation_id = new.conversation_id and user_id = new.sender_id;

  if new.kind = 'text' then
    update public.notifications set read_at = now()
    where recipient_id = new.sender_id and type = 'message'
      and conversation_id = new.conversation_id and read_at is null;

    -- One unread "new messages" notification per member per conversation, counting up.
    -- Members on the other side of a block from the sender get none (they can't see it).
    insert into public.notifications (recipient_id, actor_id, type, conversation_id)
    select m.user_id, new.sender_id, 'message', new.conversation_id
    from public.conversation_members m
    where m.conversation_id = new.conversation_id and m.user_id <> new.sender_id
      and not private.blocked_between(m.user_id, new.sender_id)
    on conflict (recipient_id, conversation_id) where type = 'message' and read_at is null
    do update set actor_id = excluded.actor_id,
                  created_at = now(),
                  event_count = public.notifications.event_count + 1;
  end if;
  return null;
end
$$;

-- Group messages from someone on the other side of a block are hidden (both ways).
drop policy "Members read messages sent since they joined" on public.messages;
create policy "Members read messages sent since they joined, except across a block"
  on public.messages for select
  to authenticated
  using (created_at >= (select public.my_joined_at(conversation_id))
         and (sender_id = (select auth.uid()) or not public.blocked_with_me(sender_id)));

-- A one-to-one chat goes quiet once either person blocks the other.
create or replace function private.messages_check_block()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'text' and exists (
       select 1 from public.conversations c
       join public.conversation_members m on m.conversation_id = c.id and m.user_id <> new.sender_id
       where c.id = new.conversation_id and not c.is_group
         and exists (select 1 from public.conversation_members s
                     where s.conversation_id = c.id and s.user_id = new.sender_id)
         and private.blocked_between(m.user_id, new.sender_id)) then
    raise exception 'cannot_message';
  end if;
  return new;
end
$$;

create trigger messages_check_block
  before insert on public.messages
  for each row execute function private.messages_check_block();

-- ===========================================================================
-- 6. Spam limits
-- ===========================================================================

-- A member in their first 24 hours.
create or replace function private.is_new_account(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = p_uid and p.created_at > now() - interval '1 day')
$$;

-- The limit that applies to this member: lower while their account is new.
create or replace function private.limit_for(p_uid uuid, p_normal integer, p_new integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.is_new_account(p_uid) then p_new else p_normal end
$$;

-- How many web links a text holds.
create or replace function private.link_count(p_text text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select count(*)::integer from regexp_matches(coalesce(p_text, ''), '(https?://|www\.)', 'gi')
$$;

-- At most 10 links in one post, comment or message (2 for a new account).
create or replace function private.check_links(p_uid uuid, p_text text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.link_count(p_text) > private.limit_for(p_uid, 10, 2) then
    raise exception 'too_many_links';
  end if;
end
$$;

-- Posts: 30 an hour (10 for a new account); the same words at most twice a day.
create or replace function private.posts_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.posts p
      where p.author_id = new.author_id and p.created_at > now() - interval '1 hour')
     >= private.limit_for(new.author_id, 30, 10) then
    raise exception 'rate_limited' using detail = 'posts';
  end if;
  if new.body <> '' then
    perform private.check_links(new.author_id, new.body);
    if (select count(*) from public.posts p
        where p.author_id = new.author_id and lower(p.body) = lower(new.body)
          and p.created_at > now() - interval '1 day') >= 2 then
      raise exception 'duplicate_content';
    end if;
  end if;
  return new;
end
$$;

-- Editing can't sneak in what posting refuses.
create or replace function private.posts_check_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body and new.body <> '' then
    perform private.check_links(new.author_id, new.body);
  end if;
  return new;
end
$$;

create trigger posts_check_edit
  before update of body on public.posts
  for each row execute function private.posts_check_edit();

create or replace function private.follows_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.follows f
      where f.follower_id = new.follower_id and f.created_at > now() - interval '1 hour')
     >= private.limit_for(new.follower_id, 100, 30) then
    raise exception 'rate_limited' using detail = 'follows';
  end if;
  return new;
end
$$;

create or replace function private.likes_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.likes l
      where l.user_id = new.user_id and l.created_at > now() - interval '1 hour')
     >= private.limit_for(new.user_id, 300, 100) then
    raise exception 'rate_limited' using detail = 'likes';
  end if;
  return new;
end
$$;

-- Comments: 60 an hour (20 for a new account); the same words at most 3 times an hour.
create or replace function private.comments_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.comments c
      where c.author_id = new.author_id and c.created_at > now() - interval '1 hour')
     >= private.limit_for(new.author_id, 60, 20) then
    raise exception 'rate_limited' using detail = 'comments';
  end if;
  perform private.check_links(new.author_id, new.body);
  if (select count(*) from public.comments c
      where c.author_id = new.author_id and lower(c.body) = lower(new.body)
        and c.created_at > now() - interval '1 hour') >= 3 then
    raise exception 'duplicate_content';
  end if;
  return new;
end
$$;

create or replace function private.comments_check_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    perform private.check_links(new.author_id, new.body);
  end if;
  return new;
end
$$;

create trigger comments_check_edit
  before update of body on public.comments
  for each row execute function private.comments_check_edit();

-- Messages: 30 a minute and 300 an hour (10 and 60 for a new account). The same
-- words sent into a 4th chat within an hour is copy-paste spam.
create or replace function private.messages_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind <> 'text' then
    return new;
  end if;
  if (select count(*) from public.messages m
      where m.sender_id = new.sender_id and m.kind = 'text' and m.created_at > now() - interval '1 minute')
       >= private.limit_for(new.sender_id, 30, 10)
     or (select count(*) from public.messages m
         where m.sender_id = new.sender_id and m.kind = 'text' and m.created_at > now() - interval '1 hour')
       >= private.limit_for(new.sender_id, 300, 60) then
    raise exception 'rate_limited' using detail = 'messages';
  end if;
  perform private.check_links(new.sender_id, new.body);
  if (select count(distinct m.conversation_id) from public.messages m
      where m.sender_id = new.sender_id and m.kind = 'text' and m.conversation_id <> new.conversation_id
        and lower(m.body) = lower(new.body) and m.created_at > now() - interval '1 hour') >= 3 then
    raise exception 'duplicate_content';
  end if;
  return new;
end
$$;

-- New conversations: 20 an hour (5 for a new account).
create or replace function private.conversations_rate_limit(p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.conversations c
      where c.created_by = p_uid and c.created_at > now() - interval '1 hour')
     >= private.limit_for(p_uid, 20, 5) then
    raise exception 'rate_limited' using detail = 'conversations';
  end if;
end
$$;

-- Photos and video per day: create_post() allows 60 and 3; a new account gets 10 and 1.
create or replace function private.post_media_new_account_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_what text := case new.kind when 'video' then 'videos' else 'images' end;
begin
  if private.is_new_account(new.owner_id)
     and (select count(*) from public.post_media m
          where m.owner_id = new.owner_id and m.kind = new.kind and m.created_at > now() - interval '1 day')
         >= (case new.kind when 'video' then 1 else 10 end) then
    raise exception 'rate_limited' using detail = v_what;
  end if;
  return new;
end
$$;

create trigger post_media_new_account_limit
  before insert on public.post_media
  for each row execute function private.post_media_new_account_limit();

-- Uploads per member per day, checked by the Storage rules below. Uploads that
-- never become part of a post still count, so nobody can fill the storage.
create or replace function public.can_upload(p_bucket text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_active_member()
     and (select count(*) from storage.objects o
          where o.bucket_id = p_bucket
            and o.name like (auth.uid()::text || '/%')
            and o.created_at > now() - interval '1 day')
         < case p_bucket when 'post-media' then private.limit_for(auth.uid(), 100, 30) else 20 end
$$;

alter policy "Members upload avatars into their own folder" on storage.objects
  with check (bucket_id = 'avatars'
              and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.can_upload('avatars')));

alter policy "Members upload headers into their own folder" on storage.objects
  with check (bucket_id = 'headers'
              and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.can_upload('headers')));

alter policy "Members upload post media into their own folder" on storage.objects
  with check (bucket_id = 'post-media'
              and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.can_upload('post-media')));

-- ===========================================================================
-- 7. Sign-up limits (used by the create-profile Edge Function)
-- ===========================================================================

-- Recent sign-ups by network address, stored only as an HMAC keyed with a
-- server secret (never the address itself), and forgotten after 2 days.
create table private.signup_log (
  ip_hash    text not null,
  created_at timestamptz not null default now()
);
create index signup_log_idx on private.signup_log (ip_hash, created_at);
revoke all on private.signup_log from public;

drop function public.admin_create_profile(uuid, text, text, text);

-- Creates the caller's profile. ONLY the create-profile Edge Function may call
-- this (service_role), after verifying the caller's session and the bot check.
-- p_ip_hash: the keyed hash of the caller's network address, or null if unknown.
create function public.admin_create_profile(
  p_user_id uuid,
  p_username text,
  p_display_name text default null,
  p_bio text default null,
  p_ip_hash text default null
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  norm text := private.normalize_username(p_username);
  problem text;
  constraint_hit text;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'no_such_user';
  end if;
  if exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'already_has_profile';
  end if;

  -- At most 3 new accounts per network address per day...
  delete from private.signup_log where created_at < now() - interval '2 days';
  if p_ip_hash is not null
     and (select count(*) from private.signup_log s
          where s.ip_hash = p_ip_hash and s.created_at > now() - interval '1 day') >= 3 then
    raise exception 'signup_limited';
  end if;
  -- ...and a site-wide brake if a bot wave gets past the bot check.
  if (select count(*) from public.profiles p where p.created_at > now() - interval '1 hour') >= 100 then
    raise exception 'signups_busy';
  end if;

  problem := private.username_problem(norm, p_user_id);
  if problem is not null then
    raise exception using message = 'username_' || problem;
  end if;

  begin
    insert into public.profiles (id, username, display_name, bio)
    values (p_user_id, norm, private.clean_optional(p_display_name), private.clean_optional(p_bio));
  exception
    when unique_violation then
      get stacked diagnostics constraint_hit = constraint_name;
      if constraint_hit = 'profiles_pkey' then
        raise exception 'already_has_profile';
      end if;
      raise exception 'username_taken';  -- lost a race with another sign-up
    when check_violation then
      raise exception 'invalid_profile';
  end;

  if p_ip_hash is not null then
    insert into private.signup_log (ip_hash) values (p_ip_hash);
  end if;

  return private.account_json(p_user_id);
end
$$;

revoke execute on function public.admin_create_profile(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.admin_create_profile(uuid, text, text, text, text) to service_role;

-- ===========================================================================
-- 8. Staff, reports, moderation history and appeals
-- ===========================================================================

-- Moderators and admins. The site owner adds the first admin from the
-- Supabase SQL editor (docs/MODERATION.md); admins can then add moderators.
create table public.staff (
  user_id  uuid primary key references public.profiles (id) on delete cascade,
  role     text not null,
  added_by uuid references public.profiles (id) on delete set null,
  added_at timestamptz not null default now(),
  constraint staff_role check (role in ('moderator', 'admin'))
);

comment on table public.staff is 'Moderators and admins. Readable only through the moderation functions.';

create table public.reports (
  id              uuid primary key default gen_random_uuid(),
  -- null once the reporter deletes their account (the report itself is kept).
  reporter_id     uuid references public.profiles (id) on delete set null,
  target_type     text not null,
  target_id       uuid not null,
  -- Who wrote the reported content (or the reported profile itself).
  target_owner_id uuid references public.profiles (id) on delete set null,
  reason          text not null,
  details         text,
  -- A copy of the content when it was reported. Erased if its author deletes their account.
  snapshot        jsonb,
  status          text not null default 'open',
  created_at      timestamptz not null default now(),
  resolved_by     uuid references public.profiles (id) on delete set null,
  resolved_at     timestamptz,
  resolution_note text,

  constraint reports_target_type check (target_type in ('post', 'comment', 'profile')),
  constraint reports_reason check (
    reason in ('spam', 'harassment', 'hate', 'violence', 'sexual', 'self_harm', 'illegal', 'impersonation', 'other')),
  constraint reports_status check (status in ('open', 'actioned', 'dismissed', 'closed')),
  constraint reports_details_valid check (
    details is null
    or (char_length(details) between 1 and 1000 and public.is_clean_text(details, true))),
  constraint reports_note_valid check (resolution_note is null or char_length(resolution_note) between 1 and 500)
);

comment on table public.reports is
  'Reports of posts, comments and profiles. Reporters see their own; staff see all. Never shown to the reported member.';

create unique index reports_one_open_per_reporter_idx
  on public.reports (reporter_id, target_type, target_id) where status = 'open';
create index reports_queue_idx on public.reports (status, created_at desc, id desc);
create index reports_target_idx on public.reports (target_type, target_id) where status = 'open';
create index reports_owner_idx on public.reports (target_owner_id, created_at desc);
create index reports_reporter_idx on public.reports (reporter_id, created_at desc);

-- Every moderation decision, append-only. actor_id null = done automatically.
create table public.moderation_actions (
  id              uuid primary key default gen_random_uuid(),
  actor_id        uuid references public.profiles (id) on delete set null,
  action          text not null,
  target_user_id  uuid references public.profiles (id) on delete set null,
  -- Kept so the history still reads correctly after the account is deleted.
  target_username text,
  post_id         uuid references public.posts (id) on delete set null,
  comment_id      uuid references public.comments (id) on delete set null,
  report_id       uuid references public.reports (id) on delete set null,
  appeal_id       uuid,
  reason          text,
  ends_at         timestamptz,
  details         jsonb,
  created_at      timestamptz not null default now(),

  constraint moderation_actions_action check (action in (
    'remove_post', 'restore_post', 'remove_comment', 'restore_comment', 'clear_profile',
    'suspend', 'unsuspend', 'suspension_expired', 'ban', 'unban',
    'dismiss_report', 'resolve_report', 'grant_appeal', 'deny_appeal', 'add_staff', 'remove_staff')),
  constraint moderation_actions_reason_valid check (reason is null or char_length(reason) between 1 and 500)
);

comment on table public.moderation_actions is 'The moderation history. Append-only: rows are never changed or deleted.';

create index moderation_actions_time_idx on public.moderation_actions (created_at desc, id desc);
create index moderation_actions_target_idx on public.moderation_actions (target_user_id, created_at desc, id desc);

create table public.appeals (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  action_id     uuid not null references public.moderation_actions (id),
  message       text not null,
  status        text not null default 'open',
  created_at    timestamptz not null default now(),
  decided_by    uuid references public.profiles (id) on delete set null,
  decided_at    timestamptz,
  decision_note text,

  -- Each decision can be appealed once.
  constraint appeals_one_per_action unique (action_id),
  constraint appeals_status check (status in ('open', 'granted', 'denied')),
  constraint appeals_message_valid check (
    char_length(message) between 1 and 2000
    and message = regexp_replace(message, '^\s+|\s+$', '', 'g')
    and public.is_clean_text(message, true)),
  constraint appeals_note_valid check (decision_note is null or char_length(decision_note) between 1 and 500)
);

create index appeals_queue_idx on public.appeals (status, created_at desc, id desc);

alter table public.moderation_actions
  add constraint moderation_actions_appeal_fk foreign key (appeal_id) references public.appeals (id) on delete set null;

revoke all on public.staff, public.reports, public.moderation_actions, public.appeals from anon, authenticated;
alter table public.staff enable row level security;
alter table public.reports enable row level security;
alter table public.moderation_actions enable row level security;
alter table public.appeals enable row level security;
-- No policies and no grants: all four are reached only through the functions below,
-- which check who is asking.

-- The history can't be rewritten. The only change allowed is a link becoming
-- null because the account, post or comment it pointed at was deleted.
create or replace function private.moderation_actions_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     or new.id <> old.id or new.action <> old.action or new.created_at <> old.created_at
     or new.reason is distinct from old.reason or new.ends_at is distinct from old.ends_at
     or new.details is distinct from old.details or new.target_username is distinct from old.target_username
     or (new.actor_id is not null and new.actor_id is distinct from old.actor_id)
     or (new.target_user_id is not null and new.target_user_id is distinct from old.target_user_id)
     or (new.post_id is not null and new.post_id is distinct from old.post_id)
     or (new.comment_id is not null and new.comment_id is distinct from old.comment_id)
     or (new.report_id is not null and new.report_id is distinct from old.report_id)
     or (new.appeal_id is not null and new.appeal_id is distinct from old.appeal_id) then
    raise exception 'moderation_history_is_append_only';
  end if;
  return new;
end
$$;

create trigger moderation_actions_append_only
  before update or delete on public.moderation_actions
  for each row execute function private.moderation_actions_append_only();

-- When an account is deleted: close the open reports about it and erase the
-- copies of its content they held. Reports it filed are kept without its name.
create or replace function private.profiles_forget_reports()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.reports
  set snapshot = null,
      status = case when status = 'open' then 'closed' else status end,
      resolved_at = coalesce(resolved_at, now()),
      resolution_note = coalesce(resolution_note, 'The account was deleted.')
  where target_owner_id = old.id;
  return old;
end
$$;

create trigger profiles_forget_reports
  before delete on public.profiles
  for each row execute function private.profiles_forget_reports();

-- ---------------------------------------------------------------------------
-- Moderation helpers
-- ---------------------------------------------------------------------------

-- The caller's staff role, or null. A suspended staff member has no powers.
create or replace function private.staff_role(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.role from public.staff s
  join public.profiles p on p.id = s.user_id
  where s.user_id = p_uid and p.suspended_at is null
$$;

-- True if the caller is an active moderator or admin. Used by the Storage rules.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.staff_role(auth.uid()) is not null
$$;

-- Raises unless the caller is staff (p_min 'moderator') or an admin (p_min 'admin').
-- Returns the caller's role.
create or replace function private.require_staff(p_min text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  v_role := private.staff_role(auth.uid());
  if v_role is null or (p_min = 'admin' and v_role <> 'admin') then
    raise exception 'not_allowed';
  end if;
  return v_role;
end
$$;

-- Staff can't act on themselves; moderators can't act on staff; admins can't act on admins.
create or replace function private.require_can_act_on(p_role text, p_target uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_target_role text := (select s.role from public.staff s where s.user_id = p_target);
begin
  if p_target is null or p_target = auth.uid() then
    raise exception 'not_allowed';
  end if;
  if v_target_role is not null and (p_role <> 'admin' or v_target_role = 'admin') then
    raise exception 'not_allowed';
  end if;
end
$$;

-- A reason or note: trimmed, 1–500 characters, one or more lines, no hidden characters.
create or replace function private.clean_reason(p text, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := nullif(regexp_replace(coalesce(p, ''), '^\s+|\s+$', '', 'g'), '');
begin
  if v is null then
    if p_required then
      raise exception 'reason_required';
    end if;
    return null;
  end if;
  if char_length(v) > 500 or not public.is_clean_text(v, true) then
    raise exception 'reason_required';
  end if;
  return v;
end
$$;

create or replace function private.log_action(
  p_action text, p_target uuid, p_reason text,
  p_post uuid default null, p_comment uuid default null, p_report uuid default null,
  p_appeal uuid default null, p_ends_at timestamptz default null, p_details jsonb default null
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  insert into public.moderation_actions
    (actor_id, action, target_user_id, target_username, post_id, comment_id, report_id, appeal_id, reason, ends_at, details)
  values (auth.uid(), p_action, p_target, (select p.username::text from public.profiles p where p.id = p_target),
          p_post, p_comment, p_report, p_appeal, p_reason, p_ends_at, p_details)
  returning id
$$;

-- Marks open reports as handled: the given one, plus every other open report
-- about the same target (or, with p_profile_reports, about this member's profile).
create or replace function private.close_reports(
  p_report uuid, p_type text, p_target uuid, p_status text, p_note text
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.reports
  set status = p_status, resolved_by = auth.uid(), resolved_at = now(), resolution_note = p_note
  where status = 'open'
    and (id = p_report or (p_type is not null and target_type = p_type and target_id = p_target))
$$;

-- Lifts one member's suspension if its time is up. Bans never expire.
create or replace function private.lift_expired_suspension(p_uid uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  with lifted as (
    update public.profiles
    set suspended_at = null, suspension_ends_at = null, suspension_reason = null
    where id = p_uid and banned_at is null and suspension_ends_at is not null and suspension_ends_at <= now()
    returning id, username
  )
  insert into public.moderation_actions (actor_id, action, target_user_id, target_username)
  select null, 'suspension_expired', id, username::text from lifted
$$;

create or replace function private.lift_all_expired_suspensions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with lifted as (
    update public.profiles
    set suspended_at = null, suspension_ends_at = null, suspension_reason = null
    where banned_at is null and suspension_ends_at is not null and suspension_ends_at <= now()
    returning id, username
  )
  insert into public.moderation_actions (actor_id, action, target_user_id, target_username)
  select null, 'suspension_expired', id, username::text from lifted;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- For an optional scheduled job (pg_cron, see docs/MODERATION.md). Not callable
-- through the API: suspensions are also lifted when the member next opens the
-- site, and whenever staff open the moderation page.
create or replace function public.lift_expired_suspensions()
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.lift_all_expired_suspensions()
$$;

-- What staff see about a member: public name and picture plus account state.
-- Not limited by blocks or suspension.
create or replace function private.mod_person(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'username', p.username::text, 'display_name', p.display_name, 'avatar_path', p.avatar_path,
    'suspended', p.suspended_at is not null, 'banned', p.banned_at is not null,
    'role', (select s.role from public.staff s where s.user_id = p.id))
  from public.profiles p where p.id = p_id
$$;

create or replace function private.action_json(a public.moderation_actions)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'action', a.action, 'actor', private.mod_person(a.actor_id),
    'target', private.mod_person(a.target_user_id), 'target_username', a.target_username,
    'post_id', a.post_id, 'comment_id', a.comment_id, 'report_id', a.report_id, 'appeal_id', a.appeal_id,
    'reason', a.reason, 'ends_at', a.ends_at, 'details', a.details, 'created_at', a.created_at)
$$;

create or replace function private.report_json(r public.reports)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id, 'target_type', r.target_type, 'target_id', r.target_id, 'reason', r.reason, 'details', r.details,
    'status', r.status, 'created_at', r.created_at, 'resolved_at', r.resolved_at, 'resolution_note', r.resolution_note,
    'reporter', private.mod_person(r.reporter_id), 'owner', private.mod_person(r.target_owner_id),
    'resolved_by', private.mod_person(r.resolved_by), 'snapshot', r.snapshot,
    'open_on_target', (select count(*) from public.reports o
                       where o.status = 'open' and o.target_type = r.target_type and o.target_id = r.target_id))
$$;

-- The account details only its owner sees (my_account): now with privacy
-- settings, moderation state and staff role.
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
    'staff_role', private.staff_role(p.id)
  )
  from public.profiles p
  where p.id = p_user_id
$$;

revoke all on all functions in schema private from public;

-- The caller's own account. Lifts their suspension first if its time is up.
create or replace function public.my_account()
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return null;
  end if;
  perform private.lift_expired_suspension(auth.uid());
  return private.account_json(auth.uid());
end
$$;

-- ===========================================================================
-- 9. Members: blocking
-- ===========================================================================

-- Blocks a member. Removes follows between you both and the notifications you
-- sent each other. Doing it twice is harmless.
create or replace function public.block_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'no_profile';
  end if;
  if p_user_id is null or p_user_id = v_uid then
    raise exception 'not_allowed';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'user_not_found';
  end if;
  if exists (select 1 from public.blocks b where b.blocker_id = v_uid and b.blocked_id = p_user_id) then
    return;
  end if;
  if (select count(*) from public.blocks b
      where b.blocker_id = v_uid and b.created_at > now() - interval '1 hour') >= 50 then
    raise exception 'rate_limited' using detail = 'blocks';
  end if;
  insert into public.blocks (blocker_id, blocked_id) values (v_uid, p_user_id);
  delete from public.follows
  where (follower_id = v_uid and followee_id = p_user_id) or (follower_id = p_user_id and followee_id = v_uid);
  delete from public.notifications
  where (recipient_id = v_uid and actor_id = p_user_id) or (recipient_id = p_user_id and actor_id = v_uid);
end
$$;

-- Unblocks. Follows removed by the block are not restored.
create or replace function public.unblock_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  delete from public.blocks where blocker_id = auth.uid() and blocked_id = p_user_id;
end
$$;

-- The people the caller has blocked, most recent first.
create or replace function public.my_blocks()
returns table (id uuid, username text, display_name text, avatar_path text, blocked_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.username::text, p.display_name, p.avatar_path, b.created_at
  from public.blocks b
  join public.profiles p on p.id = b.blocked_id
  where b.blocker_id = auth.uid()
  order by b.created_at desc, p.id desc
  limit 500
$$;

-- If the caller has blocked this username, who it is (so their profile page can
-- offer "Unblock"); otherwise null. Says nothing about who blocked the caller.
create or replace function public.blocked_profile(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'username', p.username::text, 'display_name', p.display_name,
                            'avatar_path', p.avatar_path, 'blocked_at', b.created_at)
  from public.profiles p
  join public.blocks b on b.blocked_id = p.id and b.blocker_id = auth.uid()
  where p.username_skeleton = public.username_skeleton(private.normalize_username(p_username))
    and lower(p.username::text) = private.normalize_username(p_username)
$$;

-- ===========================================================================
-- 10. Chats: blocks and "who can message me"
-- ===========================================================================

create or replace function public.start_direct_conversation(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() then
    raise exception 'not_allowed';
  end if;
  if p_user_id is null or p_user_id = v_uid then
    raise exception 'not_allowed';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id and p.suspended_at is null) then
    raise exception 'user_not_found';
  end if;
  if private.blocked_between(v_uid, p_user_id) then
    raise exception 'cannot_message';
  end if;
  v_key := least(v_uid, p_user_id)::text || ':' || greatest(v_uid, p_user_id)::text;
  select c.id into v_id from public.conversations c where c.direct_key = v_key;
  if found then
    return v_id;
  end if;
  -- Their "who can message me" setting applies to new chats only.
  if not private.accepts_messages_from(p_user_id, v_uid) then
    raise exception 'cannot_message';
  end if;
  perform private.conversations_rate_limit(v_uid);
  begin
    insert into public.conversations (is_group, created_by, direct_key) values (false, v_uid, v_key)
    returning id into v_id;
  exception when unique_violation then
    -- The other person started it at the same moment.
    select c.id into v_id from public.conversations c where c.direct_key = v_key;
    return v_id;
  end;
  insert into public.conversation_members (conversation_id, user_id, role)
  values (v_id, v_uid, 'member'), (v_id, p_user_id, 'member');
  return v_id;
end
$$;

create or replace function private.add_group_members(p_conversation_id uuid, p_actor uuid, p_user_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_title text := (select c.title from public.conversations c where c.id = p_conversation_id);
  v_id uuid;
begin
  select coalesce(array_agg(distinct u), '{}') into v_ids
  from unnest(coalesce(p_user_ids, '{}')) u
  where u is not null and u <> p_actor
    and not exists (select 1 from public.conversation_members m
                    where m.conversation_id = p_conversation_id and m.user_id = u);
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  if exists (select 1 from unnest(v_ids) u
             where not exists (select 1 from public.profiles p where p.id = u and p.suspended_at is null)) then
    raise exception 'user_not_found';
  end if;
  -- Nobody is put in a group by someone they've blocked (or who blocked them),
  -- or against their "who can message me" setting. The error doesn't say which.
  if exists (select 1 from unnest(v_ids) u
             where private.blocked_between(p_actor, u) or not private.accepts_messages_from(u, p_actor)) then
    raise exception 'cannot_message';
  end if;
  if (select count(*) from public.conversation_members m where m.conversation_id = p_conversation_id)
     + cardinality(v_ids) > 50 then
    raise exception 'group_full';
  end if;

  foreach v_id in array v_ids loop
    insert into public.conversation_members (conversation_id, user_id, role) values (p_conversation_id, v_id, 'member');
    insert into public.messages (conversation_id, sender_id, kind, target_id) values (p_conversation_id, p_actor, 'added', v_id);
    perform private.notify(v_id, p_actor, 'group_added', null, null, p_conversation_id, v_title);
  end loop;
  return cardinality(v_ids);
end
$$;

-- Deletes one of the caller's own text messages, for everyone, for good.
create or replace function public.delete_message(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  delete from public.messages where id = p_message_id and sender_id = auth.uid() and kind = 'text';
  if not found then
    raise exception 'message_not_found';
  end if;
end
$$;

revoke all on all functions in schema private from public;

-- ===========================================================================
-- 11. Members: reporting, account standing and appeals
-- ===========================================================================

-- Reports a post, comment or profile. Reporting the same thing again while the
-- first report is open returns that report. Returns { id, already_reported }.
create or replace function public.report_content(
  p_target_type text, p_target_id uuid, p_reason text, p_details text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_details text := nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), '');
  v_owner uuid;
  v_snapshot jsonb;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'no_profile';
  end if;
  if p_reason is null or p_reason not in
     ('spam', 'harassment', 'hate', 'violence', 'sexual', 'self_harm', 'illegal', 'impersonation', 'other')
     or (v_details is not null and (char_length(v_details) > 1000 or not public.is_clean_text(v_details, true))) then
    raise exception 'invalid_report';
  end if;

  -- The content must exist, be live, and not be the caller's own.
  if p_target_type = 'post' then
    select po.author_id,
           jsonb_build_object('body', po.body, 'author_username', pr.username::text, 'created_at', po.created_at,
                              'is_repost', po.is_repost, 'repost_of_id', po.repost_of_id,
                              'media', coalesce((select jsonb_agg(jsonb_build_object('path', m.storage_path, 'kind', m.kind,
                                                                                     'alt_text', m.alt_text) order by m.position)
                                                 from public.post_media m where m.post_id = po.id), '[]'::jsonb))
      into v_owner, v_snapshot
    from public.posts po join public.profiles pr on pr.id = po.author_id
    where po.id = p_target_id and po.deleted_at is null and pr.suspended_at is null;
    if not found then
      raise exception 'post_not_found';
    end if;
  elsif p_target_type = 'comment' then
    select c.author_id,
           jsonb_build_object('body', c.body, 'author_username', pr.username::text, 'created_at', c.created_at,
                              'post_id', c.post_id, 'parent_id', c.parent_id)
      into v_owner, v_snapshot
    from public.comments c
    join public.profiles pr on pr.id = c.author_id
    join public.posts po on po.id = c.post_id
    where c.id = p_target_id and c.deleted_at is null and po.deleted_at is null and pr.suspended_at is null;
    if not found then
      raise exception 'comment_not_found';
    end if;
  elsif p_target_type = 'profile' then
    select pr.id,
           jsonb_build_object('username', pr.username::text, 'display_name', pr.display_name, 'bio', pr.bio,
                              'avatar_path', pr.avatar_path, 'header_path', pr.header_path)
      into v_owner, v_snapshot
    from public.profiles pr where pr.id = p_target_id and pr.suspended_at is null;
    if not found then
      raise exception 'user_not_found';
    end if;
  else
    raise exception 'invalid_report';
  end if;
  if v_owner = v_uid then
    raise exception 'not_allowed';
  end if;

  select r.id into v_id from public.reports r
  where r.reporter_id = v_uid and r.target_type = p_target_type and r.target_id = p_target_id and r.status = 'open';
  if found then
    return jsonb_build_object('id', v_id, 'already_reported', true);
  end if;

  if (select count(*) from public.reports r
      where r.reporter_id = v_uid and r.created_at > now() - interval '1 hour') >= 20
     or (select count(*) from public.reports r
         where r.reporter_id = v_uid and r.created_at > now() - interval '1 day') >= 100 then
    raise exception 'rate_limited' using detail = 'reports';
  end if;

  insert into public.reports (reporter_id, target_type, target_id, target_owner_id, reason, details, snapshot)
  values (v_uid, p_target_type, p_target_id, v_owner, p_reason, v_details, v_snapshot)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'already_reported', false);
end
$$;

-- The caller's own reports, newest first: what they reported and what happened.
-- Moderators' names and notes are not included.
create or replace function public.my_reports(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, target_type text, reason text, status text,
               resolved_at timestamptz, summary text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.created_at, r.target_type, r.reason, r.status, r.resolved_at,
         case when r.snapshot is null then null
              when r.target_type = 'profile' then '@' || (r.snapshot ->> 'username')
              else '@' || coalesce(r.snapshot ->> 'author_username', '?') || ': ' || left(coalesce(r.snapshot ->> 'body', ''), 120)
         end
  from public.reports r
  where r.reporter_id = auth.uid()
    and (p_before_time is null
         or (r.created_at, r.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by r.created_at desc, r.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Whether a decision about the caller can still be appealed.
create or replace function private.appealable(a public.moderation_actions)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.appeals ap where ap.action_id = a.id)
     and case a.action
           when 'suspend' then exists (select 1 from public.profiles p
                                       where p.id = a.target_user_id and p.suspended_at is not null and p.banned_at is null)
           when 'ban' then exists (select 1 from public.profiles p where p.id = a.target_user_id and p.banned_at is not null)
           when 'remove_post' then exists (select 1 from public.posts p where p.id = a.post_id and p.removed_at is not null)
           when 'remove_comment' then exists (select 1 from public.comments c
                                              where c.id = a.comment_id and c.removed_at is not null)
           else false
         end
$$;

-- The caller's account standing: whether they're suspended or banned, and every
-- decision about them, with appeals. Never says which moderator decided.
create or replace function public.my_standing()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  perform private.lift_expired_suspension(v_uid);
  return (
    select jsonb_build_object(
      'suspended', p.suspended_at is not null,
      'banned', p.banned_at is not null,
      'suspension_ends_at', p.suspension_ends_at,
      'suspension_reason', p.suspension_reason,
      'actions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', a.id, 'action', a.action, 'reason', a.reason, 'created_at', a.created_at, 'ends_at', a.ends_at,
                 'post_id', a.post_id, 'comment_id', a.comment_id,
                 'excerpt', coalesce((select left(po.body, 140) from public.posts po where po.id = a.post_id),
                                     (select left(c.body, 140) from public.comments c where c.id = a.comment_id)),
                 'appealable', private.appealable(a),
                 'appeal', (select jsonb_build_object('status', ap.status, 'created_at', ap.created_at,
                                                      'decided_at', ap.decided_at, 'decision_note', ap.decision_note)
                            from public.appeals ap where ap.action_id = a.id))
               order by a.created_at desc, a.id desc)
        from public.moderation_actions a
        where a.id in (select x.id from public.moderation_actions x
                       where x.target_user_id = v_uid
                         and x.action in ('remove_post', 'remove_comment', 'clear_profile', 'suspend', 'ban',
                                          'restore_post', 'restore_comment', 'unsuspend', 'unban', 'suspension_expired',
                                          'grant_appeal', 'deny_appeal')
                       order by x.created_at desc, x.id desc
                       limit 50)), '[]'::jsonb))
    from public.profiles p where p.id = v_uid);
end
$$;

-- Appeals a decision about the caller (a suspension, a ban, or removed content).
-- Each decision can be appealed once. Suspended and banned members can appeal.
create or replace function public.submit_appeal(p_action_id uuid, p_message text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_action public.moderation_actions;
  v_message text := regexp_replace(coalesce(p_message, ''), '^\s+|\s+$', '', 'g');
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_action from public.moderation_actions a where a.id = p_action_id and a.target_user_id = v_uid;
  if not found then
    raise exception 'appeal_not_allowed';
  end if;
  if exists (select 1 from public.appeals ap where ap.action_id = p_action_id) then
    raise exception 'already_appealed';
  end if;
  if not private.appealable(v_action) then
    raise exception 'appeal_not_allowed';
  end if;
  if char_length(v_message) not between 1 and 2000 or not public.is_clean_text(v_message, true) then
    raise exception 'invalid_appeal';
  end if;
  insert into public.appeals (user_id, action_id, message) values (v_uid, p_action_id, v_message)
  returning id into v_id;
  return v_id;
end
$$;

-- ===========================================================================
-- 12. Staff: reading
-- ===========================================================================

-- Reports by status ('open', 'actioned', 'dismissed', 'closed'), newest first.
create or replace function public.mod_reports(
  p_status text default 'open',
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, report jsonb)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_staff('moderator');
  perform private.lift_all_expired_suspensions();
  return query
    select r.id, r.created_at, private.report_json(r)
    from public.reports r
    where r.status = coalesce(p_status, 'open')
      and (p_before_time is null
           or (r.created_at, r.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    order by r.created_at desc, r.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 100);
end
$$;

-- One report, with the content as it is NOW and the author's moderation history.
create or replace function public.mod_report(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.reports;
  v_current jsonb;
begin
  perform private.require_staff('moderator');
  select * into r from public.reports x where x.id = p_report_id;
  if not found then
    return null;
  end if;
  if r.target_type = 'post' then
    v_current := (select jsonb_build_object(
                    'exists', true, 'body', po.body, 'deleted', po.deleted_at is not null and po.removed_at is null,
                    'removed', po.removed_at is not null, 'removal_reason', po.removal_reason,
                    'post_id', po.id,
                    'media', coalesce((select jsonb_agg(jsonb_build_object('path', m.storage_path, 'kind', m.kind,
                                                                           'alt_text', m.alt_text) order by m.position)
                                       from public.post_media m where m.post_id = po.id and m.file_removed_at is null),
                                      '[]'::jsonb))
                  from public.posts po where po.id = r.target_id);
  elsif r.target_type = 'comment' then
    v_current := (select jsonb_build_object(
                    'exists', true, 'body', c.body, 'deleted', c.deleted_at is not null and c.removed_at is null,
                    'removed', c.removed_at is not null, 'removal_reason', c.removal_reason, 'post_id', c.post_id)
                  from public.comments c where c.id = r.target_id);
  else
    v_current := (select jsonb_build_object(
                    'exists', true, 'username', p.username::text, 'display_name', p.display_name, 'bio', p.bio,
                    'avatar_path', p.avatar_path, 'header_path', p.header_path)
                  from public.profiles p where p.id = r.target_id);
  end if;
  return private.report_json(r) || jsonb_build_object(
    'current', coalesce(v_current, jsonb_build_object('exists', false)),
    'owner_history', coalesce((select jsonb_agg(private.action_json(a) order by a.created_at desc, a.id desc)
                               from public.moderation_actions a
                               where a.id in (select x.id from public.moderation_actions x
                                              where r.target_owner_id is not null and x.target_user_id = r.target_owner_id
                                              order by x.created_at desc, x.id desc limit 20)), '[]'::jsonb));
end
$$;

-- A member as staff see them: account state, recent posts (including removed
-- ones), reports about them and their moderation history. Never their messages.
create or replace function public.mod_member(p_username text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  p public.profiles;
begin
  perform private.require_staff('moderator');
  select * into p from public.profiles x
  where x.username_skeleton = public.username_skeleton(private.normalize_username(p_username))
    and lower(x.username::text) = private.normalize_username(p_username);
  if not found then
    return null;
  end if;
  perform private.lift_expired_suspension(p.id);
  select * into p from public.profiles x where x.id = p.id;
  return jsonb_build_object(
    'person', private.mod_person(p.id),
    'bio', p.bio, 'header_path', p.header_path, 'created_at', p.created_at,
    'post_count', p.post_count, 'follower_count', p.follower_count, 'following_count', p.following_count,
    'suspended_at', p.suspended_at, 'suspension_ends_at', p.suspension_ends_at,
    'suspension_reason', p.suspension_reason, 'banned_at', p.banned_at,
    'new_account', p.created_at > now() - interval '1 day',
    'open_reports', (select count(*) from public.reports r where r.target_owner_id = p.id and r.status = 'open'),
    'total_reports', (select count(*) from public.reports r where r.target_owner_id = p.id),
    'recent_posts', coalesce((select jsonb_agg(jsonb_build_object(
                                'id', po.id, 'body', left(po.body, 280), 'created_at', po.created_at,
                                'is_repost', po.is_repost,
                                'deleted', po.deleted_at is not null and po.removed_at is null,
                                'removed', po.removed_at is not null) order by po.created_at desc, po.id desc)
                              from (select * from public.posts x where x.author_id = p.id
                                    order by x.created_at desc, x.id desc limit 10) po), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(private.action_json(a) order by a.created_at desc, a.id desc)
                         from public.moderation_actions a
                         where a.id in (select x.id from public.moderation_actions x where x.target_user_id = p.id
                                        order by x.created_at desc, x.id desc limit 50)), '[]'::jsonb));
end
$$;

-- The moderation history, newest first; optionally about one member.
create or replace function public.mod_log(
  p_user_id uuid default null,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, entry jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_staff('moderator');
  return query
    select a.id, a.created_at, private.action_json(a)
    from public.moderation_actions a
    where (p_user_id is null or a.target_user_id = p_user_id)
      and (p_before_time is null
           or (a.created_at, a.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    order by a.created_at desc, a.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 100);
end
$$;

-- Appeals by status, newest first.
create or replace function public.mod_appeals(
  p_status text default 'open',
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, appeal jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_staff('moderator');
  return query
    select ap.id, ap.created_at, jsonb_build_object(
             'id', ap.id, 'status', ap.status, 'message', ap.message, 'created_at', ap.created_at,
             'decided_at', ap.decided_at, 'decision_note', ap.decision_note,
             'decided_by', private.mod_person(ap.decided_by),
             'user', private.mod_person(ap.user_id),
             'action', private.action_json(a),
             'excerpt', coalesce((select left(po.body, 280) from public.posts po where po.id = a.post_id),
                                 (select left(c.body, 280) from public.comments c where c.id = a.comment_id)))
    from public.appeals ap
    join public.moderation_actions a on a.id = ap.action_id
    where ap.status = coalesce(p_status, 'open')
      and (p_before_time is null
           or (ap.created_at, ap.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    order by ap.created_at desc, ap.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 100);
end
$$;

-- The moderation team.
create or replace function public.mod_staff()
returns table (person jsonb, role text, added_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_staff('moderator');
  return query
    select private.mod_person(s.user_id), s.role, s.added_at
    from public.staff s
    order by (s.role = 'admin') desc, s.added_at, s.user_id;
end
$$;

-- ===========================================================================
-- 13. Staff: decisions
-- ===========================================================================

-- Removes a post. Returns its media file paths, which the moderator's browser
-- then erases from Storage (the Storage rules let staff delete only such files).
create or replace function public.mod_remove_post(p_post_id uuid, p_reason text, p_report_id uuid default null)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_post public.posts;
begin
  select * into v_post from public.posts p where p.id = p_post_id for update;
  if not found or v_post.deleted_at is not null then
    raise exception 'post_not_found';
  end if;
  perform private.require_can_act_on(v_role, v_post.author_id);
  update public.posts
  set deleted_at = now(), removed_at = now(), removed_by = auth.uid(), removal_reason = v_reason
  where id = p_post_id;
  update public.post_media set file_removed_at = now() where post_id = p_post_id and file_removed_at is null;
  perform private.close_reports(p_report_id, 'post', p_post_id, 'actioned', v_reason);
  perform private.log_action('remove_post', v_post.author_id, v_reason, p_post_id, null, p_report_id);
  return coalesce((select array_agg(m.storage_path order by m.position)
                   from public.post_media m where m.post_id = p_post_id), '{}');
end
$$;

-- Puts a removed post back (its words; removed photos and video are gone for good).
create or replace function public.mod_restore_post(p_post_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_post public.posts;
begin
  select * into v_post from public.posts p where p.id = p_post_id for update;
  if not found or v_post.removed_at is null then
    raise exception 'post_not_found';
  end if;
  perform private.require_can_act_on(v_role, v_post.author_id);
  update public.posts
  set deleted_at = null, removed_at = null, removed_by = null, removal_reason = null
  where id = p_post_id;
  perform private.log_action('restore_post', v_post.author_id, v_reason, p_post_id);
end
$$;

-- Removes a comment, and the replies under it, together.
create or replace function public.mod_remove_comment(p_comment_id uuid, p_reason text, p_report_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_comment public.comments;
  v_now timestamptz := now();
begin
  select * into v_comment from public.comments c where c.id = p_comment_id for update;
  if not found or v_comment.deleted_at is not null then
    raise exception 'comment_not_found';
  end if;
  perform private.require_can_act_on(v_role, v_comment.author_id);
  update public.comments
  set deleted_at = v_now, removed_at = v_now, removed_by = auth.uid(), removal_reason = v_reason
  where id = p_comment_id;
  -- Replies are hidden with it (stamped with the same time, so a restore brings exactly them back).
  update public.comments set deleted_at = v_now where parent_id = p_comment_id and deleted_at is null;
  perform private.close_reports(p_report_id, 'comment', p_comment_id, 'actioned', v_reason);
  perform private.log_action('remove_comment', v_comment.author_id, v_reason, v_comment.post_id, p_comment_id, p_report_id);
end
$$;

create or replace function public.mod_restore_comment(p_comment_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_comment public.comments;
begin
  select * into v_comment from public.comments c where c.id = p_comment_id for update;
  if not found or v_comment.removed_at is null then
    raise exception 'comment_not_found';
  end if;
  perform private.require_can_act_on(v_role, v_comment.author_id);
  update public.comments set deleted_at = null
  where parent_id = p_comment_id and deleted_at = v_comment.removed_at and removed_at is null;
  update public.comments set deleted_at = null, removed_at = null, removed_by = null, removal_reason = null
  where id = p_comment_id;
  perform private.log_action('restore_comment', v_comment.author_id, v_reason, v_comment.post_id, p_comment_id);
end
$$;

-- Clears parts of a profile: any of 'display_name', 'bio', 'avatar', 'header'.
-- Returns { avatars: [path], headers: [path] }: files the moderator's browser erases.
create or replace function public.mod_clear_profile(
  p_user_id uuid, p_fields text[], p_reason text, p_report_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_fields text[] := (select coalesce(array_agg(distinct f order by f), '{}') from unnest(coalesce(p_fields, '{}')) f);
  v_profile public.profiles;
begin
  if cardinality(v_fields) = 0
     or exists (select 1 from unnest(v_fields) f where f not in ('display_name', 'bio', 'avatar', 'header')) then
    raise exception 'bad_request';
  end if;
  select * into v_profile from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform private.require_can_act_on(v_role, p_user_id);
  update public.profiles
  set display_name = case when 'display_name' = any (v_fields) then null else display_name end,
      bio = case when 'bio' = any (v_fields) then null else bio end,
      avatar_path = case when 'avatar' = any (v_fields) then null else avatar_path end,
      header_path = case when 'header' = any (v_fields) then null else header_path end
  where id = p_user_id;
  perform private.close_reports(p_report_id, 'profile', p_user_id, 'actioned', v_reason);
  perform private.log_action('clear_profile', p_user_id, v_reason, null, null, p_report_id, null, null,
                             jsonb_build_object('fields', to_jsonb(v_fields)));
  return jsonb_build_object(
    'avatars', case when 'avatar' = any (v_fields) and v_profile.avatar_path is not null
                    then jsonb_build_array(v_profile.avatar_path) else '[]'::jsonb end,
    'headers', case when 'header' = any (v_fields) and v_profile.header_path is not null
                    then jsonb_build_array(v_profile.header_path) else '[]'::jsonb end);
end
$$;

-- Suspends a member for 1–365 days: they can sign in, read, appeal and delete
-- their account, but not post, comment, like, follow or message, and their
-- profile and posts are hidden from everyone until it ends.
create or replace function public.mod_suspend(p_user_id uuid, p_days integer, p_reason text, p_report_id uuid default null)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_profile public.profiles;
  v_ends timestamptz;
begin
  if p_days is null or p_days not between 1 and 365 then
    raise exception 'invalid_duration';
  end if;
  select * into v_profile from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform private.require_can_act_on(v_role, p_user_id);
  if v_profile.banned_at is not null then
    raise exception 'is_banned';
  end if;
  v_ends := now() + make_interval(days => p_days);
  update public.profiles
  set suspended_at = coalesce(suspended_at, now()), suspension_ends_at = v_ends, suspension_reason = v_reason
  where id = p_user_id;
  perform private.close_reports(p_report_id, 'profile', p_user_id, 'actioned', v_reason);
  perform private.log_action('suspend', p_user_id, v_reason, null, null, p_report_id, null, v_ends,
                             jsonb_build_object('days', p_days));
  return v_ends;
end
$$;

-- Lifts a suspension early. (A ban needs an admin: mod_unban.)
create or replace function public.mod_unsuspend(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_reason text := private.clean_reason(p_reason, true);
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform private.require_can_act_on(v_role, p_user_id);
  if v_profile.banned_at is not null then
    raise exception 'is_banned';
  end if;
  if v_profile.suspended_at is null then
    return;
  end if;
  update public.profiles set suspended_at = null, suspension_ends_at = null, suspension_reason = null
  where id = p_user_id;
  perform private.log_action('unsuspend', p_user_id, v_reason);
end
$$;

-- Admins only: a permanent suspension. A banned member also loses any staff role.
create or replace function public.mod_ban(p_user_id uuid, p_reason text, p_report_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('admin');
  v_reason text := private.clean_reason(p_reason, true);
begin
  if not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'user_not_found';
  end if;
  perform private.require_can_act_on(v_role, p_user_id);
  update public.profiles
  set suspended_at = coalesce(suspended_at, now()), banned_at = now(), suspension_ends_at = null,
      suspension_reason = v_reason
  where id = p_user_id;
  delete from public.staff where user_id = p_user_id;
  perform private.close_reports(p_report_id, 'profile', p_user_id, 'actioned', v_reason);
  perform private.log_action('ban', p_user_id, v_reason, null, null, p_report_id);
end
$$;

create or replace function public.mod_unban(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('admin');
  v_reason text := private.clean_reason(p_reason, true);
begin
  perform private.require_can_act_on(v_role, p_user_id);
  update public.profiles
  set suspended_at = null, banned_at = null, suspension_ends_at = null, suspension_reason = null
  where id = p_user_id and banned_at is not null;
  if not found then
    raise exception 'user_not_found';
  end if;
  perform private.log_action('unban', p_user_id, v_reason);
end
$$;

-- Closes a report without (or after) acting: 'dismissed' or 'actioned'.
create or replace function public.mod_resolve_report(p_report_id uuid, p_status text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_note text := private.clean_reason(p_note, false);
  v_report public.reports;
begin
  if p_status not in ('dismissed', 'actioned') then
    raise exception 'bad_request';
  end if;
  select * into v_report from public.reports r where r.id = p_report_id for update;
  if not found or v_report.status <> 'open' then
    raise exception 'report_not_found';
  end if;
  -- Nobody judges a report about themselves.
  if v_report.target_owner_id = auth.uid() then
    raise exception 'not_allowed';
  end if;
  update public.reports
  set status = p_status, resolved_by = auth.uid(), resolved_at = now(), resolution_note = v_note
  where id = p_report_id;
  perform private.log_action(case p_status when 'dismissed' then 'dismiss_report' else 'resolve_report' end,
                             v_report.target_owner_id, v_note, null, null, p_report_id);
end
$$;

-- Grants (reverses the decision) or denies an appeal. Ban appeals need an admin.
create or replace function public.mod_decide_appeal(p_appeal_id uuid, p_grant boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := private.require_staff('moderator');
  v_note text := private.clean_reason(p_note, true);
  v_appeal public.appeals;
  v_action public.moderation_actions;
begin
  select * into v_appeal from public.appeals ap where ap.id = p_appeal_id for update;
  if not found or v_appeal.status <> 'open' then
    raise exception 'appeal_not_found';
  end if;
  select * into v_action from public.moderation_actions a where a.id = v_appeal.action_id;
  perform private.require_can_act_on(v_role, v_appeal.user_id);
  if v_action.action = 'ban' and v_role <> 'admin' then
    raise exception 'not_allowed';
  end if;

  if p_grant then
    if v_action.action in ('suspend', 'ban') then
      -- Granting a suspension appeal never lifts a ban that came later.
      update public.profiles
      set suspended_at = null, banned_at = null, suspension_ends_at = null, suspension_reason = null
      where id = v_appeal.user_id and (v_action.action = 'ban' or banned_at is null);
    elsif v_action.action = 'remove_post' then
      update public.posts set deleted_at = null, removed_at = null, removed_by = null, removal_reason = null
      where id = v_action.post_id and removed_at is not null;
    elsif v_action.action = 'remove_comment' then
      update public.comments set deleted_at = null
      where parent_id = v_action.comment_id and removed_at is null
        and deleted_at = (select c.removed_at from public.comments c where c.id = v_action.comment_id);
      update public.comments set deleted_at = null, removed_at = null, removed_by = null, removal_reason = null
      where id = v_action.comment_id and removed_at is not null;
    end if;
  end if;

  update public.appeals
  set status = case when p_grant then 'granted' else 'denied' end,
      decided_by = auth.uid(), decided_at = now(), decision_note = v_note
  where id = p_appeal_id;
  perform private.log_action(case when p_grant then 'grant_appeal' else 'deny_appeal' end,
                             v_appeal.user_id, v_note, v_action.post_id, v_action.comment_id, null, p_appeal_id);
end
$$;

-- Admins only: makes someone a moderator or admin, or (null) removes a moderator.
-- Admins can't change their own role or demote another admin (the site owner
-- does that from the SQL editor), so the team can't lock itself out.
create or replace function public.admin_set_staff_role(p_username text, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
  v_current text;
begin
  perform private.require_staff('admin');
  if p_role is not null and p_role not in ('moderator', 'admin') then
    raise exception 'bad_request';
  end if;
  select p.id into v_target from public.profiles p
  where p.username_skeleton = public.username_skeleton(private.normalize_username(p_username))
    and lower(p.username::text) = private.normalize_username(p_username) and p.suspended_at is null;
  if not found then
    raise exception 'user_not_found';
  end if;
  if v_target = auth.uid() then
    raise exception 'not_allowed';
  end if;
  v_current := (select s.role from public.staff s where s.user_id = v_target);
  if v_current = 'admin' then
    raise exception 'not_allowed';
  end if;
  if p_role is null then
    if v_current is null then
      return;
    end if;
    delete from public.staff where user_id = v_target;
    perform private.log_action('remove_staff', v_target, null, null, null, null, null, null,
                               jsonb_build_object('role', v_current));
  else
    if v_current is not distinct from p_role then
      return;
    end if;
    insert into public.staff (user_id, role, added_by) values (v_target, p_role, auth.uid())
    on conflict (user_id) do update set role = excluded.role, added_by = excluded.added_by, added_at = now();
    perform private.log_action('add_staff', v_target, null, null, null, null, null, null,
                               jsonb_build_object('role', p_role));
  end if;
end
$$;

revoke all on all functions in schema private from public;

-- ===========================================================================
-- 14. Storage: staff may erase only files of removed content
-- ===========================================================================

-- True for a file staff may delete: post media of a post moderators removed,
-- or a picture no profile uses any more (one a moderator cleared).
create or replace function public.file_is_moderated(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.staff_role(auth.uid()) is not null
     and case p_bucket
           when 'post-media' then exists (select 1 from public.post_media m
                                          where m.storage_path = p_name and m.file_removed_at is not null)
           when 'avatars' then not exists (select 1 from public.profiles p where p.avatar_path = p_name)
           when 'headers' then not exists (select 1 from public.profiles p where p.header_path = p_name)
           else false
         end
$$;

-- Deleting needs both rules: Storage's delete also reads the rows it removes.
create policy "Staff see files of removed content"
  on storage.objects for select
  to authenticated
  using (bucket_id in ('post-media', 'avatars', 'headers') and public.file_is_moderated(bucket_id, name));

create policy "Staff erase files of removed content"
  on storage.objects for delete
  to authenticated
  using (bucket_id in ('post-media', 'avatars', 'headers') and public.file_is_moderated(bucket_id, name));

-- ===========================================================================
-- 15. Function privileges
-- ===========================================================================

revoke execute on function
  public.blocked_with_me(uuid),
  public.can_upload(text),
  public.is_staff(),
  public.file_is_moderated(text, text),
  public.lift_expired_suspensions(),
  public.block_user(uuid),
  public.unblock_user(uuid),
  public.my_blocks(),
  public.blocked_profile(text),
  public.delete_message(uuid),
  public.report_content(text, uuid, text, text),
  public.my_reports(timestamptz, uuid, integer),
  public.my_standing(),
  public.submit_appeal(uuid, text),
  public.mod_reports(text, timestamptz, uuid, integer),
  public.mod_report(uuid),
  public.mod_member(text),
  public.mod_log(uuid, timestamptz, uuid, integer),
  public.mod_appeals(text, timestamptz, uuid, integer),
  public.mod_staff(),
  public.mod_remove_post(uuid, text, uuid),
  public.mod_restore_post(uuid, text),
  public.mod_remove_comment(uuid, text, uuid),
  public.mod_restore_comment(uuid, text),
  public.mod_clear_profile(uuid, text[], text, uuid),
  public.mod_suspend(uuid, integer, text, uuid),
  public.mod_unsuspend(uuid, text),
  public.mod_ban(uuid, text, uuid),
  public.mod_unban(uuid, text),
  public.mod_resolve_report(uuid, text, text),
  public.mod_decide_appeal(uuid, boolean, text),
  public.admin_set_staff_role(text, text)
from public, anon, authenticated;

-- Members (the staff functions check the caller's role themselves, so a
-- non-member calling one gets "not allowed").
grant execute on function
  public.blocked_with_me(uuid),
  public.can_upload(text),
  public.is_staff(),
  public.file_is_moderated(text, text),
  public.block_user(uuid),
  public.unblock_user(uuid),
  public.my_blocks(),
  public.blocked_profile(text),
  public.delete_message(uuid),
  public.report_content(text, uuid, text, text),
  public.my_reports(timestamptz, uuid, integer),
  public.my_standing(),
  public.submit_appeal(uuid, text),
  public.mod_reports(text, timestamptz, uuid, integer),
  public.mod_report(uuid),
  public.mod_member(text),
  public.mod_log(uuid, timestamptz, uuid, integer),
  public.mod_appeals(text, timestamptz, uuid, integer),
  public.mod_staff(),
  public.mod_remove_post(uuid, text, uuid),
  public.mod_restore_post(uuid, text),
  public.mod_remove_comment(uuid, text, uuid),
  public.mod_restore_comment(uuid, text),
  public.mod_clear_profile(uuid, text[], text, uuid),
  public.mod_suspend(uuid, integer, text, uuid),
  public.mod_unsuspend(uuid, text),
  public.mod_ban(uuid, text, uuid),
  public.mod_unban(uuid, text),
  public.mod_resolve_report(uuid, text, text),
  public.mod_decide_appeal(uuid, boolean, text),
  public.admin_set_staff_role(text, text)
to authenticated;
-- lift_expired_suspensions() is for a scheduled job only (run as the database owner).
