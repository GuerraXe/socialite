-- SociaLite, Stages 7 and 9: private messages, group chats and notifications.
--
-- Rules this file enforces IN THE DATABASE (the website is never trusted):
--   * only the members of a conversation can see it, its member list or its
--     messages. Signed-out visitors can't read any of it, and no public
--     function returns it;
--   * a member sees only the messages sent since they joined (someone added to
--     a group doesn't get its earlier history), and a removed member loses
--     access to everything;
--   * messages are sent as the caller, by members only, and only as plain text.
--     Group events ("alice added bob") are written by the database;
--   * only a group's owner can add or remove members or rename it. Anyone can
--     leave. When the owner leaves, the longest-standing member becomes owner,
--     and when everyone has left the conversation is deleted;
--   * a group holds at most 50 members;
--   * notifications are written ONLY by triggers. The recipient can read them
--     and mark them read, nothing else;
--   * spam limits: 300 messages an hour (30 a minute), 20 new conversations an hour.
--
-- Messages are NOT end-to-end encrypted. They are private to their members, but
-- whoever runs the database (the site owner) can technically read them. The
-- website says so plainly.
--
-- Live updates: messages and notifications are published to Supabase Realtime
-- ("Postgres Changes"). Realtime checks these same row rules for every
-- subscriber before delivering a row, so nobody receives another person's rows.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.conversations (
  id              uuid primary key default gen_random_uuid(),
  is_group        boolean not null,
  -- Groups only: 1–80 characters, one line.
  title           text,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  -- Moves forward with every message, so the inbox lists recent chats first.
  last_message_at timestamptz not null default now(),
  -- One-to-one chats only: "<smaller id>:<larger id>", so each pair has one chat.
  direct_key      text unique,

  constraint conversations_kind check (
    (is_group and direct_key is null and title is not null)
    or (not is_group and direct_key is not null and title is null)),
  constraint conversations_title_valid check (
    title is null
    or (char_length(title) between 1 and 80
        and title = regexp_replace(title, '^\s+|\s+$', '', 'g')
        and public.is_clean_text(title, false)))
);

comment on table public.conversations is
  'One-to-one chats and group chats. Visible only to their members. Messages are private but not end-to-end encrypted.';

create table public.conversation_members (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  role            text not null default 'member',
  joined_at       timestamptz not null default now(),
  -- Messages after this time (from other people) are unread. Private to the member.
  last_read_at    timestamptz not null default now(),
  primary key (conversation_id, user_id),
  constraint conversation_members_role check (role in ('owner', 'member'))
);

create index conversation_members_user_idx on public.conversation_members (user_id);

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  -- 'text' is written by members; the rest are group events written by the database:
  -- created (body = name), added / removed (target = who), left, renamed (body = new name).
  kind            text not null default 'text',
  body            text not null default '',
  target_id       uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),

  constraint messages_kind check (kind in ('text', 'created', 'added', 'removed', 'left', 'renamed')),
  constraint messages_body_valid check (
    (kind = 'text'
     and char_length(body) between 1 and 4000
     and body ~ '\S'
     and body = regexp_replace(body, '^\s+|\s+$', '', 'g')
     and public.is_clean_text(body, true))
    or (kind <> 'text' and char_length(body) <= 80))
);

comment on table public.messages is
  'Messages in conversations. Visible only to members, and only from when they joined. Not end-to-end encrypted.';

create index messages_conversation_idx on public.messages (conversation_id, created_at desc, id desc);
create index messages_sender_idx on public.messages (sender_id, created_at desc);

create table public.notifications (
  id              uuid primary key default gen_random_uuid(),
  recipient_id    uuid not null references public.profiles (id) on delete cascade,
  actor_id        uuid not null references public.profiles (id) on delete cascade,
  type            text not null,
  post_id         uuid references public.posts (id) on delete cascade,
  comment_id      uuid references public.comments (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete cascade,
  -- Unread "new messages" notifications are combined per conversation; this counts them.
  event_count     integer not null default 1,
  -- A group's name at the time (for "removed you from …", when you can no longer see it).
  detail          text,
  created_at      timestamptz not null default now(),
  read_at         timestamptz,

  constraint notifications_type check (
    type in ('follow', 'like', 'comment', 'reply', 'repost', 'quote', 'message', 'group_added', 'group_removed')),
  constraint notifications_not_self check (recipient_id <> actor_id)
);

comment on table public.notifications is
  'Written only by database triggers. Each member can read their own and mark them read.';

create index notifications_recipient_idx on public.notifications (recipient_id, created_at desc, id desc);
create index notifications_unread_idx on public.notifications (recipient_id) where read_at is null;
-- At most one unread "new messages" notification per member per conversation.
create unique index notifications_one_unread_message_idx
  on public.notifications (recipient_id, conversation_id)
  where type = 'message' and read_at is null;

-- ---------------------------------------------------------------------------
-- Helpers for the row rules. They only answer questions about the CALLER's
-- own memberships, so letting members run them reveals nothing.
-- ---------------------------------------------------------------------------

create or replace function public.is_conversation_member(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.conversation_members m
    where m.conversation_id = p_conversation_id and m.user_id = auth.uid()
  )
$$;

-- When the caller joined a conversation (null if they aren't a member).
create or replace function public.my_joined_at(p_conversation_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select m.joined_at from public.conversation_members m
  where m.conversation_id = p_conversation_id and m.user_id = auth.uid()
$$;

-- The caller's own "read up to" time. Other members' read times stay private.
create or replace function public.my_last_read_at(p_conversation_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select m.last_read_at from public.conversation_members m
  where m.conversation_id = p_conversation_id and m.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------------
-- Privileges and row level security
-- ---------------------------------------------------------------------------

revoke all on public.conversations, public.conversation_members, public.messages, public.notifications
  from anon, authenticated;

-- Signed-out visitors get nothing at all. Members can read rows the policies allow.
grant select (id, is_group, title, created_by, created_at, last_message_at) on public.conversations to authenticated;
grant select (conversation_id, user_id, role, joined_at) on public.conversation_members to authenticated;
grant select (id, conversation_id, sender_id, kind, body, target_id, created_at) on public.messages to authenticated;
grant insert (conversation_id, body) on public.messages to authenticated;
grant select (id, recipient_id, actor_id, type, post_id, comment_id, conversation_id, event_count, detail, created_at, read_at)
  on public.notifications to authenticated;
-- No other writes: conversations, members and read times change only through the functions below,
-- and notifications only through triggers and mark_notifications_read().

alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.notifications enable row level security;

create policy "Conversations are visible to their members"
  on public.conversations for select
  to authenticated
  using ((select public.is_conversation_member(id)));

create policy "Members see who else is in their conversations"
  on public.conversation_members for select
  to authenticated
  using ((select public.is_conversation_member(conversation_id)));

create policy "Members read messages sent since they joined"
  on public.messages for select
  to authenticated
  using (created_at >= (select public.my_joined_at(conversation_id)));

create policy "Members send text messages as themselves"
  on public.messages for insert
  to authenticated
  with check (sender_id = (select auth.uid())
              and kind = 'text'
              and target_id is null
              and (select public.is_active_member())
              and (select public.is_conversation_member(conversation_id)));

create policy "Members read their own notifications"
  on public.notifications for select
  to authenticated
  using (recipient_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Triggers on messages: spam limits, ordering, unread state, notifications
-- ---------------------------------------------------------------------------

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
      where m.sender_id = new.sender_id and m.kind = 'text' and m.created_at > now() - interval '1 minute') >= 30
     or (select count(*) from public.messages m
         where m.sender_id = new.sender_id and m.kind = 'text' and m.created_at > now() - interval '1 hour') >= 300 then
    raise exception 'rate_limited' using detail = 'messages';
  end if;
  return new;
end
$$;

create trigger messages_rate_limit
  before insert on public.messages
  for each row execute function private.messages_rate_limit();

-- Nobody can back-date a message or pick its id: the time is always "now".
create or replace function private.messages_stamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();
  return new;
end
$$;

create trigger messages_stamp
  before insert on public.messages
  for each row execute function private.messages_stamp();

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
    insert into public.notifications (recipient_id, actor_id, type, conversation_id)
    select m.user_id, new.sender_id, 'message', new.conversation_id
    from public.conversation_members m
    where m.conversation_id = new.conversation_id and m.user_id <> new.sender_id
    on conflict (recipient_id, conversation_id) where type = 'message' and read_at is null
    do update set actor_id = excluded.actor_id,
                  created_at = now(),
                  event_count = public.notifications.event_count + 1;
  end if;
  return null;
end
$$;

create trigger messages_after_insert
  after insert on public.messages
  for each row execute function private.messages_after_insert();

-- When a member leaves or their account is deleted: hand a group to the
-- longest-standing member if its owner is gone, and delete a conversation
-- nobody is left in.
create or replace function private.conversation_members_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.conversation_members m where m.conversation_id = old.conversation_id) then
    delete from public.conversations where id = old.conversation_id;
  elsif old.role = 'owner'
        and not exists (select 1 from public.conversation_members m
                        where m.conversation_id = old.conversation_id and m.role = 'owner') then
    update public.conversation_members set role = 'owner'
    where (conversation_id, user_id) = (
      select m.conversation_id, m.user_id from public.conversation_members m
      where m.conversation_id = old.conversation_id
      order by m.joined_at, m.user_id
      limit 1);
  end if;
  return null;
end
$$;

create trigger conversation_members_after_delete
  after delete on public.conversation_members
  for each row execute function private.conversation_members_after_delete();

-- ---------------------------------------------------------------------------
-- Notification triggers on follows, likes, comments and reposts.
-- Nobody is notified about their own actions.
-- ---------------------------------------------------------------------------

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
$$;

create or replace function private.follows_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify(new.followee_id, new.follower_id, 'follow');
  else
    -- Unfollowing takes the notification back.
    delete from public.notifications
    where type = 'follow' and recipient_id = old.followee_id and actor_id = old.follower_id;
  end if;
  return null;
end
$$;

create trigger follows_notify
  after insert or delete on public.follows
  for each row execute function private.follows_notify();

create or replace function private.likes_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify((select p.author_id from public.posts p where p.id = new.post_id),
                           new.user_id, 'like', new.post_id);
  else
    delete from public.notifications
    where type = 'like' and actor_id = old.user_id and post_id = old.post_id;
  end if;
  return null;
end
$$;

create trigger likes_notify
  after insert or delete on public.likes
  for each row execute function private.likes_notify();

-- A comment notifies the post's author. A reply notifies the comment it
-- answers, and the post's author too (once) if they're someone else.
create or replace function private.comments_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_author uuid := (select p.author_id from public.posts p where p.id = new.post_id);
  v_parent_author uuid;
begin
  if new.parent_id is null then
    perform private.notify(v_post_author, new.author_id, 'comment', new.post_id, new.id);
  else
    v_parent_author := (select c.author_id from public.comments c where c.id = new.parent_id);
    perform private.notify(v_parent_author, new.author_id, 'reply', new.post_id, new.id);
    if v_post_author is distinct from v_parent_author then
      perform private.notify(v_post_author, new.author_id, 'comment', new.post_id, new.id);
    end if;
  end if;
  return null;
end
$$;

create trigger comments_notify
  after insert on public.comments
  for each row execute function private.comments_notify();

-- A plain repost notifies the original's author (and undoing it takes that
-- back). A quote notifies them with a link to the quote.
create or replace function private.reposts_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_original_author uuid;
begin
  if new.repost_of_id is null then
    return null;
  end if;
  if tg_op = 'INSERT' then
    v_original_author := (select p.author_id from public.posts p where p.id = new.repost_of_id);
    if new.is_repost then
      perform private.notify(v_original_author, new.author_id, 'repost', new.repost_of_id);
    else
      perform private.notify(v_original_author, new.author_id, 'quote', new.id);
    end if;
  elsif new.is_repost and old.deleted_at is null and new.deleted_at is not null then
    delete from public.notifications
    where type = 'repost' and actor_id = new.author_id and post_id = new.repost_of_id;
  end if;
  return null;
end
$$;

create trigger posts_reposts_notify
  after insert or update of deleted_at on public.posts
  for each row execute function private.reposts_notify();

-- ---------------------------------------------------------------------------
-- Group membership changes (used by the functions below)
-- ---------------------------------------------------------------------------

-- Adds members to a group as p_actor: each must be a visible, active member and
-- not already in it; a group holds at most 50. Writes "added" events and
-- notifies each new member. Returns how many were added.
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

-- Raises unless the caller is the owner of this group.
create or replace function private.require_group_owner(p_conversation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  if not exists (select 1 from public.conversations c
                 join public.conversation_members m on m.conversation_id = c.id
                 where c.id = p_conversation_id and c.is_group and m.user_id = auth.uid()) then
    raise exception 'conversation_not_found';
  end if;
  if not public.is_active_member()
     or not exists (select 1 from public.conversation_members m
                    where m.conversation_id = p_conversation_id and m.user_id = auth.uid() and m.role = 'owner') then
    raise exception 'not_allowed';
  end if;
end
$$;

create or replace function private.conversations_rate_limit(p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.conversations c
      where c.created_by = p_uid and c.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'rate_limited' using detail = 'conversations';
  end if;
end
$$;

create or replace function private.clean_title(p_title text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
begin
  if char_length(v) not between 1 and 80 or not public.is_clean_text(v, false) then
    raise exception 'invalid_title';
  end if;
  return v;
end
$$;

revoke all on all functions in schema private from public;

-- ---------------------------------------------------------------------------
-- Starting and managing conversations (as the caller)
-- ---------------------------------------------------------------------------

-- Opens the one-to-one chat with another member, creating it if needed.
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
  v_key := least(v_uid, p_user_id)::text || ':' || greatest(v_uid, p_user_id)::text;
  select c.id into v_id from public.conversations c where c.direct_key = v_key;
  if found then
    return v_id;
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

-- Creates a group chat owned by the caller, with a name and at least one other member.
create or replace function public.create_group(p_title text, p_member_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_title text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() then
    raise exception 'not_allowed';
  end if;
  v_title := private.clean_title(p_title);
  if not exists (select 1 from unnest(coalesce(p_member_ids, '{}')) u where u is not null and u <> v_uid) then
    raise exception 'group_needs_members';
  end if;
  perform private.conversations_rate_limit(v_uid);
  insert into public.conversations (is_group, title, created_by) values (true, v_title, v_uid)
  returning id into v_id;
  insert into public.conversation_members (conversation_id, user_id, role) values (v_id, v_uid, 'owner');
  insert into public.messages (conversation_id, sender_id, kind, body) values (v_id, v_uid, 'created', v_title);
  perform private.add_group_members(v_id, v_uid, p_member_ids);
  return v_id;
end
$$;

-- The group owner adds people. Returns how many were added.
create or replace function public.add_group_members(p_conversation_id uuid, p_user_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_group_owner(p_conversation_id);
  return private.add_group_members(p_conversation_id, auth.uid(), p_user_ids);
end
$$;

-- The group owner removes someone else. (To leave yourself, use leave_group.)
create or replace function public.remove_group_member(p_conversation_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
begin
  perform private.require_group_owner(p_conversation_id);
  if p_user_id = auth.uid() then
    raise exception 'not_allowed';
  end if;
  delete from public.conversation_members where conversation_id = p_conversation_id and user_id = p_user_id;
  if not found then
    raise exception 'user_not_found';
  end if;
  v_title := (select c.title from public.conversations c where c.id = p_conversation_id);
  insert into public.messages (conversation_id, sender_id, kind, target_id)
  values (p_conversation_id, auth.uid(), 'removed', p_user_id);
  -- Their unread "new messages" notification would now lead nowhere.
  delete from public.notifications
  where recipient_id = p_user_id and conversation_id = p_conversation_id and type in ('message', 'group_added');
  perform private.notify(p_user_id, auth.uid(), 'group_removed', null, null, null, v_title);
end
$$;

-- Leaves a group. Anyone can, even a suspended member.
create or replace function public.leave_group(p_conversation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  if not exists (select 1 from public.conversations c
                 join public.conversation_members m on m.conversation_id = c.id
                 where c.id = p_conversation_id and c.is_group and m.user_id = auth.uid()) then
    raise exception 'conversation_not_found';
  end if;
  insert into public.messages (conversation_id, sender_id, kind) values (p_conversation_id, auth.uid(), 'left');
  delete from public.notifications
  where recipient_id = auth.uid() and conversation_id = p_conversation_id;
  -- The trigger hands over ownership, or deletes the group if nobody is left.
  delete from public.conversation_members where conversation_id = p_conversation_id and user_id = auth.uid();
end
$$;

-- The group owner renames it.
create or replace function public.rename_group(p_conversation_id uuid, p_title text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
begin
  perform private.require_group_owner(p_conversation_id);
  v_title := private.clean_title(p_title);
  if (select c.title from public.conversations c where c.id = p_conversation_id) = v_title then
    return v_title;
  end if;
  update public.conversations set title = v_title where id = p_conversation_id;
  insert into public.messages (conversation_id, sender_id, kind, body)
  values (p_conversation_id, auth.uid(), 'renamed', v_title);
  return v_title;
end
$$;

-- Marks a conversation read up to now, along with its "new messages" notification.
create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.conversation_members set last_read_at = greatest(last_read_at, now())
  where conversation_id = p_conversation_id and user_id = auth.uid();
  update public.notifications set read_at = now()
  where recipient_id = auth.uid() and conversation_id = p_conversation_id and type = 'message' and read_at is null;
end
$$;

-- Marks some (p_ids) or all (null) of the caller's notifications read. Returns how many changed.
create or replace function public.mark_notifications_read(p_ids uuid[] default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.notifications set read_at = now()
  where recipient_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ---------------------------------------------------------------------------
-- Reading. All run with the CALLER's rights (security invoker), so every row
-- still passes the rules above: a non-member simply gets nothing.
-- ---------------------------------------------------------------------------

-- A member's public name and picture, or null if hidden (suspended) or deleted.
create or replace function public.person_card(p_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'username', p.username::text,
                            'display_name', p.display_name, 'avatar_path', p.avatar_path)
  from public.profiles p where p.id = p_id
$$;

-- The caller's conversations, most recent activity first. A one-to-one chat
-- appears for the other person once it has a message.
create or replace function public.my_conversations(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, is_group boolean, title text, last_message_at timestamptz, member_count integer,
  unread_count integer, my_role text, other_member jsonb, last_message jsonb
)
language sql
stable
set search_path = ''
as $$
  select c.id, c.is_group, c.title, c.last_message_at,
         (select count(*)::integer from public.conversation_members m where m.conversation_id = c.id),
         (select count(*)::integer from (
            select 1 from public.messages x
            where x.conversation_id = c.id and x.sender_id <> (select auth.uid())
              and x.created_at > public.my_last_read_at(c.id)
            limit 100) u),
         me.role,
         case when not c.is_group then
           (select public.person_card(m.user_id) from public.conversation_members m
            where m.conversation_id = c.id and m.user_id <> (select auth.uid()) limit 1) end,
         (select jsonb_build_object('id', x.id, 'kind', x.kind, 'body', left(x.body, 200), 'created_at', x.created_at,
                                    'sender', public.person_card(x.sender_id), 'target', public.person_card(x.target_id))
          from public.messages x where x.conversation_id = c.id
          order by x.created_at desc, x.id desc limit 1)
  from public.conversations c
  join public.conversation_members me on me.conversation_id = c.id and me.user_id = (select auth.uid())
  where (c.is_group or c.created_by = (select auth.uid())
         or exists (select 1 from public.messages x where x.conversation_id = c.id))
    and (p_before_time is null
         or (c.last_message_at, c.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by c.last_message_at desc, c.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- One conversation with its members (owner first, then by when they joined), or null.
create or replace function public.conversation_details(p_conversation_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id, 'is_group', c.is_group, 'title', c.title, 'created_at', c.created_at,
    'my_role', (select m.role from public.conversation_members m
                where m.conversation_id = c.id and m.user_id = (select auth.uid())),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
                           'id', m.user_id, 'role', m.role, 'joined_at', m.joined_at,
                           'person', public.person_card(m.user_id))
                         order by (m.role = 'owner') desc, m.joined_at, m.user_id)
                         from public.conversation_members m where m.conversation_id = c.id), '[]'::jsonb))
  from public.conversations c
  where c.id = p_conversation_id
$$;

-- Messages, newest first, older than a cursor (for "load older").
create or replace function public.conversation_messages(
  p_conversation_id uuid,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 30
)
returns table (id uuid, conversation_id uuid, kind text, body text, created_at timestamptz, sender jsonb, target jsonb)
language sql
stable
set search_path = ''
as $$
  select x.id, x.conversation_id, x.kind, x.body, x.created_at,
         coalesce(public.person_card(x.sender_id), jsonb_build_object('id', x.sender_id)),
         case when x.target_id is not null
              then coalesce(public.person_card(x.target_id), jsonb_build_object('id', x.target_id)) end
  from public.messages x
  where x.conversation_id = p_conversation_id
    and (p_before_time is null
         or (x.created_at, x.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by x.created_at desc, x.id desc
  limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

-- Messages, oldest first, newer than a cursor (to catch up after a live update).
create or replace function public.conversation_messages_after(
  p_conversation_id uuid,
  p_after_time timestamptz,
  p_after_id uuid default null,
  p_limit integer default 100
)
returns table (id uuid, conversation_id uuid, kind text, body text, created_at timestamptz, sender jsonb, target jsonb)
language sql
stable
set search_path = ''
as $$
  select x.id, x.conversation_id, x.kind, x.body, x.created_at,
         coalesce(public.person_card(x.sender_id), jsonb_build_object('id', x.sender_id)),
         case when x.target_id is not null
              then coalesce(public.person_card(x.target_id), jsonb_build_object('id', x.target_id)) end
  from public.messages x
  where x.conversation_id = p_conversation_id
    and (x.created_at, x.id) > (p_after_time, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid))
  order by x.created_at, x.id
  limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;

-- True while what a notification points at still exists and is visible to the
-- caller (a deleted post or comment, or a group you left, hides it).
create or replace function public.notification_is_live(
  p_type text, p_actor uuid, p_post uuid, p_comment uuid, p_conversation uuid
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.profiles a where a.id = p_actor)
     and (p_post is null or exists (select 1 from public.posts p where p.id = p_post))
     and (p_comment is null or exists (select 1 from public.comments c where c.id = p_comment))
     and (p_type not in ('message', 'group_added')
          or exists (select 1 from public.conversations c where c.id = p_conversation))
$$;

-- The caller's notifications, newest first.
create or replace function public.my_notifications(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, type text, created_at timestamptz, read_at timestamptz, event_count integer,
  actor jsonb, post_id uuid, comment_id uuid, conversation_id uuid, title text, excerpt text
)
language sql
stable
set search_path = ''
as $$
  select n.id, n.type, n.created_at, n.read_at, n.event_count,
         public.person_card(n.actor_id),
         n.post_id, n.comment_id, n.conversation_id,
         coalesce((select c.title from public.conversations c where c.id = n.conversation_id), n.detail),
         case when n.comment_id is not null
                then (select left(c.body, 140) from public.comments c where c.id = n.comment_id)
              when n.post_id is not null
                then (select left(p.body, 140) from public.posts p where p.id = n.post_id) end
  from public.notifications n
  where n.recipient_id = (select auth.uid())
    and public.notification_is_live(n.type, n.actor_id, n.post_id, n.comment_id, n.conversation_id)
    and (p_before_time is null
         or (n.created_at, n.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by n.created_at desc, n.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Badge numbers: unread notifications, and conversations with unread messages.
create or replace function public.inbox_counts()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'notifications', (select count(*) from public.notifications n
                      where n.recipient_id = (select auth.uid()) and n.read_at is null
                        and public.notification_is_live(n.type, n.actor_id, n.post_id, n.comment_id, n.conversation_id)),
    'messages', (select count(*) from public.conversation_members m
                 where m.user_id = (select auth.uid())
                   and exists (select 1 from public.messages x
                               where x.conversation_id = m.conversation_id
                                 and x.sender_id <> (select auth.uid())
                                 and x.created_at > public.my_last_read_at(m.conversation_id))))
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: nothing here is available to signed-out visitors.
-- ---------------------------------------------------------------------------

revoke execute on function
  public.is_conversation_member(uuid),
  public.my_joined_at(uuid),
  public.my_last_read_at(uuid),
  public.start_direct_conversation(uuid),
  public.create_group(text, uuid[]),
  public.add_group_members(uuid, uuid[]),
  public.remove_group_member(uuid, uuid),
  public.leave_group(uuid),
  public.rename_group(uuid, text),
  public.mark_conversation_read(uuid),
  public.mark_notifications_read(uuid[]),
  public.person_card(uuid),
  public.my_conversations(timestamptz, uuid, integer),
  public.conversation_details(uuid),
  public.conversation_messages(uuid, timestamptz, uuid, integer),
  public.conversation_messages_after(uuid, timestamptz, uuid, integer),
  public.notification_is_live(text, uuid, uuid, uuid, uuid),
  public.my_notifications(timestamptz, uuid, integer),
  public.inbox_counts()
from public, anon, authenticated;

grant execute on function
  public.is_conversation_member(uuid),
  public.my_joined_at(uuid),
  public.my_last_read_at(uuid),
  public.start_direct_conversation(uuid),
  public.create_group(text, uuid[]),
  public.add_group_members(uuid, uuid[]),
  public.remove_group_member(uuid, uuid),
  public.leave_group(uuid),
  public.rename_group(uuid, text),
  public.mark_conversation_read(uuid),
  public.mark_notifications_read(uuid[]),
  public.person_card(uuid),
  public.my_conversations(timestamptz, uuid, integer),
  public.conversation_details(uuid),
  public.conversation_messages(uuid, timestamptz, uuid, integer),
  public.conversation_messages_after(uuid, timestamptz, uuid, integer),
  public.notification_is_live(text, uuid, uuid, uuid, uuid),
  public.my_notifications(timestamptz, uuid, integer),
  public.inbox_counts()
to authenticated;

-- ---------------------------------------------------------------------------
-- Live updates: Supabase Realtime sends new messages and notifications to open
-- browser tabs, checking the row rules above for every subscriber.
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table public.messages, public.notifications;
