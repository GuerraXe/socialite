-- SociaLite, Stage 2: identity, profiles, usernames and profile pictures.
--
-- Rules this file enforces IN THE DATABASE (the website is never trusted):
--   * one profile per signed-in user, created only by the create-profile Edge Function
--     (which checks the bot challenge first);
--   * usernames are lowercase a-z 0-9 _, 3-20 characters, unique ignoring case,
--     and also unique by "look-alike skeleton" (alice / a1ice / alice_ count as the same);
--   * reserved names (admin, support, socialite, ...) can't be claimed;
--   * a username change is allowed once every 30 days, and the old name is held for
--     30 days so nobody else can grab it to impersonate you;
--   * a deleted account's username is held for 30 days for the same reason;
--   * users can edit ONLY their own display name, bio and picture, nothing else;
--   * pictures can only be uploaded into a folder named after your own user id.
--
-- No recovery secret of any kind is stored here. Sign-in uses Supabase's Web3
-- provider, which stores only a public address in auth.identities.

create extension if not exists citext with schema extensions;

create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------------
-- Text helpers (pure functions; public so CHECK constraints and generated
-- columns can run them for any role).
-- ---------------------------------------------------------------------------

-- Folds look-alike usernames together: 0->o, 1 and i->l, underscores
-- dropped, rn->m, vv->w. Two usernames with the same skeleton can't both exist.
create or replace function public.username_skeleton(u text)
returns text
language sql
immutable strict parallel safe
set search_path = ''
as $$
  select replace(replace(replace(translate(lower(u), '01i', 'oll'), '_', ''), 'rn', 'm'), 'vv', 'w')
$$;

-- False if the text holds control characters or invisible/direction-changing
-- characters (zero-width spaces, right-to-left overrides, soft hyphens...),
-- which are used to make one name look like another.
create or replace function public.is_clean_text(t text, allow_newlines boolean)
returns boolean
language sql
immutable strict parallel safe
set search_path = ''
as $$
  select t !~ (case when allow_newlines then '[\x01-\x09\x0B-\x1F\x7F]' else '[\x01-\x1F\x7F]' end)
     and t !~ '[­​-‏‪-‮⁠-⁤⁦-⁩﻿]'
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id                    uuid primary key references auth.users (id) on delete cascade,
  username              extensions.citext not null,
  username_skeleton     text generated always as (public.username_skeleton(username::text)) stored,
  display_name          text,
  bio                   text,
  avatar_path           text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  username_changed_at   timestamptz,
  recovery_confirmed_at timestamptz,
  suspended_at          timestamptz,
  post_count            integer not null default 0,
  follower_count        integer not null default 0,
  following_count       integer not null default 0,

  constraint profiles_username_key unique (username),
  constraint profiles_username_skeleton_key unique (username_skeleton),
  constraint profiles_username_format
    check (username::text ~ '^[a-z0-9_]{3,20}$' and username::text ~ '[a-z0-9]'),
  constraint profiles_display_name_valid
    check (display_name is null
           or (char_length(display_name) between 1 and 50
               and display_name = btrim(display_name)
               and public.is_clean_text(display_name, false))),
  constraint profiles_bio_valid
    check (bio is null
           or (char_length(bio) between 1 and 300 and public.is_clean_text(bio, true))),
  -- A profile picture must live in the owner's own folder of the avatars bucket.
  constraint profiles_avatar_path_own_folder
    check (avatar_path is null
           or avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,64}\.(webp|jpg|png)$'))
);

comment on table public.profiles is 'One public profile per user. Created only by the create-profile Edge Function.';

-- Names nobody can register. Not readable through the API.
create table public.reserved_usernames (
  username extensions.citext primary key
);

insert into public.reserved_usernames (username) values
  ('about'), ('account'), ('admin'), ('administrator'), ('anonymous'), ('api'), ('contact'),
  ('everyone'), ('explore'), ('help'), ('here'), ('join'), ('login'), ('logout'), ('messages'),
  ('mod'), ('moderator'), ('mods'), ('new'), ('notifications'), ('null'), ('official'),
  ('privacy'), ('profile'), ('root'), ('rules'), ('security'), ('settings'), ('signin'),
  ('signup'), ('socialite'), ('staff'), ('support'), ('system'), ('terms'), ('undefined'), ('www');

-- Usernames recently given up (changed away from, or account deleted).
-- While held, only user_id may take the name back; a null user_id means nobody can.
create table public.username_holds (
  username_skeleton text primary key,
  username          extensions.citext not null,
  user_id           uuid references auth.users (id) on delete set null,
  held_until        timestamptz not null
);

-- ---------------------------------------------------------------------------
-- Privileges. Supabase grants everything on new tables to anon/authenticated
-- by default; take it all back and grant only what each role needs.
-- ---------------------------------------------------------------------------

revoke all on public.profiles, public.reserved_usernames, public.username_holds from anon, authenticated;

-- Everyone may read the public columns. Private columns (recovery_confirmed_at,
-- username_changed_at, suspended_at, the skeleton) are only returned to their
-- owner, through my_account().
grant select (id, username, display_name, bio, avatar_path, created_at,
              post_count, follower_count, following_count)
  on public.profiles to anon, authenticated;

-- The ONLY columns a user may change directly. Username changes go through
-- change_username(); counters and suspension are never writable by users.
grant update (display_name, bio, avatar_path) on public.profiles to authenticated;

alter table public.profiles enable row level security;
alter table public.reserved_usernames enable row level security;
alter table public.username_holds enable row level security;
-- (reserved_usernames and username_holds have no policies: invisible to anon/authenticated.)

create policy "Profiles are public unless suspended"
  on public.profiles for select
  to anon, authenticated
  using (suspended_at is null or id = (select auth.uid()));

create policy "Users can edit their own profile"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()) and suspended_at is null)
  with check (id = (select auth.uid()));

-- No INSERT or DELETE policy: profiles are created by the create-profile
-- Edge Function and removed when the auth user is deleted (delete-account).

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create or replace function private.profiles_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function private.profiles_touch_updated_at();

-- When a profile is deleted, hold its username for 30 days so a newcomer
-- can't immediately take it and pretend to be the old owner.
create or replace function private.profiles_hold_deleted_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.username_holds (username_skeleton, username, user_id, held_until)
  values (old.username_skeleton, old.username, null, now() + interval '30 days')
  on conflict (username_skeleton) do update
    set username = excluded.username, user_id = null,
        held_until = greatest(public.username_holds.held_until, excluded.held_until);
  return old;
end
$$;

create trigger profiles_hold_deleted_username
  after delete on public.profiles
  for each row execute function private.profiles_hold_deleted_username();

-- ---------------------------------------------------------------------------
-- Internal helpers (schema "private" is not reachable through the API)
-- ---------------------------------------------------------------------------

-- Returns null if p_username (already lowercased) may be used by p_user_id,
-- otherwise one of: invalid, reserved, taken, too_similar, held.
create or replace function private.username_problem(p_username text, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  skel text;
begin
  if p_username is null or p_username !~ '^[a-z0-9_]{3,20}$' or p_username !~ '[a-z0-9]' then
    return 'invalid';
  end if;
  skel := public.username_skeleton(p_username);

  if exists (select 1 from public.reserved_usernames r where public.username_skeleton(r.username::text) = skel)
     or starts_with(skel, public.username_skeleton('admin'))
     or starts_with(skel, public.username_skeleton('official'))
     or starts_with(skel, public.username_skeleton('moderator'))
     or position(public.username_skeleton('socialite') in skel) > 0 then
    return 'reserved';
  end if;

  if exists (select 1 from public.profiles p where p.username_skeleton = skel and p.id is distinct from p_user_id) then
    if exists (select 1 from public.profiles p
               where lower(p.username::text) = p_username and p.id is distinct from p_user_id) then
      return 'taken';
    end if;
    return 'too_similar';
  end if;

  -- coalesce(..., false): a hold with no owner (deleted account) blocks everyone,
  -- and an anonymous caller (p_user_id null) owns no holds.
  if exists (select 1 from public.username_holds h
             where h.username_skeleton = skel
               and h.held_until > now()
               and not coalesce(h.user_id = p_user_id, false)) then
    return 'held';
  end if;

  return null;
end
$$;

create or replace function private.normalize_username(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(regexp_replace(btrim(coalesce(p, '')), '^@', ''))
$$;

-- Trims surrounding whitespace (including newlines) and turns '' into null.
create or replace function private.clean_optional(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(coalesce(p, ''), '^\s+|\s+$', '', 'g'), '')
$$;

-- Everything the owner may see about their own account.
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
    'created_at', p.created_at,
    'username_changed_at', p.username_changed_at,
    'next_username_change_at',
      case when p.username_changed_at is null then null
           else p.username_changed_at + interval '30 days' end,
    'recovery_confirmed_at', p.recovery_confirmed_at,
    'suspended', p.suspended_at is not null
  )
  from public.profiles p
  where p.id = p_user_id
$$;

revoke all on all functions in schema private from public;

-- ---------------------------------------------------------------------------
-- API functions
-- ---------------------------------------------------------------------------

-- Anyone (even signed out) may ask whether a username can be registered.
-- Returns 'available' or one of: invalid, reserved, taken, too_similar, held.
create or replace function public.username_status(p_username text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.username_problem(private.normalize_username(p_username), auth.uid()), 'available')
$$;

-- Creates the caller's profile. ONLY the create-profile Edge Function may call
-- this (service_role), after verifying the caller's session and the bot check.
create or replace function public.admin_create_profile(
  p_user_id uuid,
  p_username text,
  p_display_name text default null,
  p_bio text default null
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

  return private.account_json(p_user_id);
end
$$;

-- The caller's own account, or null if they have no profile yet.
create or replace function public.my_account()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select private.account_json(auth.uid())
$$;

-- Records that the caller confirmed saving their recovery key.
create or replace function public.confirm_recovery_saved()
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.profiles set recovery_confirmed_at = now()
  where id = auth.uid() and recovery_confirmed_at is null;
  return private.account_json(auth.uid());
end
$$;

-- Changes the caller's username. Rules: at most once every 30 days (the very
-- first change is allowed at any time), the new name must pass every
-- registration rule, and the old name is held for the caller for 30 days.
create or replace function public.change_username(p_new_username text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  norm text := private.normalize_username(p_new_username);
  current_profile public.profiles;
  problem text;
begin
  if uid is null then
    raise exception 'not_signed_in';
  end if;

  select * into current_profile from public.profiles where id = uid for update;
  if not found then
    raise exception 'no_profile';
  end if;
  if current_profile.suspended_at is not null then
    raise exception 'suspended';
  end if;
  if lower(current_profile.username::text) = norm then
    return private.account_json(uid);  -- nothing to change
  end if;
  if current_profile.username_changed_at is not null
     and current_profile.username_changed_at > now() - interval '30 days' then
    raise exception using message = 'username_rate_limited',
      detail = to_char((current_profile.username_changed_at + interval '30 days') at time zone 'UTC',
                       'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  end if;

  problem := private.username_problem(norm, uid);
  if problem is not null then
    raise exception using message = 'username_' || problem;
  end if;

  -- Hold the old name for its owner.
  insert into public.username_holds (username_skeleton, username, user_id, held_until)
  values (current_profile.username_skeleton, current_profile.username, uid, now() + interval '30 days')
  on conflict (username_skeleton) do update
    set username = excluded.username, user_id = excluded.user_id, held_until = excluded.held_until;

  -- Taking back one of your own held names releases the hold.
  delete from public.username_holds
  where username_skeleton = public.username_skeleton(norm) and user_id = uid;

  begin
    update public.profiles
    set username = norm, username_changed_at = now()
    where id = uid;
  exception when unique_violation then
    raise exception 'username_taken';
  end;

  return private.account_json(uid);
end
$$;

-- True if the caller has a profile and is not suspended. Used by storage rules.
create or replace function public.is_active_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.suspended_at is null
  )
$$;

-- Function privileges. Postgres lets PUBLIC run new functions, and Supabase also
-- grants anon/authenticated by default, so revoke first, then grant exactly.
revoke execute on function
  public.username_status(text),
  public.admin_create_profile(uuid, text, text, text),
  public.my_account(),
  public.confirm_recovery_saved(),
  public.change_username(text),
  public.is_active_member()
from public, anon, authenticated;

grant execute on function public.username_status(text) to anon, authenticated;
grant execute on function public.my_account() to authenticated;
grant execute on function public.confirm_recovery_saved() to authenticated;
grant execute on function public.change_username(text) to authenticated;
grant execute on function public.is_active_member() to authenticated;
grant execute on function public.admin_create_profile(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Storage: profile pictures
-- ---------------------------------------------------------------------------

-- Public bucket (pictures are public anyway), 2 MB, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Only an active member may write, and only inside avatars/<their-user-id>/.
create policy "Members upload avatars into their own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_active_member())
  );

create policy "Members see their own avatar files"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Members replace their own avatar files"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Members delete their own avatar files"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
