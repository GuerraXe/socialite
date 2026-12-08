-- SociaLite, Stage 4: header images, posts, follows and chronological feeds.
--
-- Rules this file enforces IN THE DATABASE (the website is never trusted):
--   * anyone, signed in or not, can read public profiles, posts and who follows whom;
--   * only an active member (has a profile, not suspended) can post or follow;
--   * a post is always written as yourself (author_id comes from the login token);
--   * only the author can delete a post; deleted posts disappear for everyone;
--   * you can't follow yourself, or follow someone twice;
--   * posts, follower and following counts are kept by triggers, never by the browser;
--   * spam limits: at most 30 posts and 100 follows per member per hour;
--   * header images can only be uploaded into a folder named after your own user id.
--
-- Feeds are strictly newest first. Nothing here ranks, scores or recommends.
-- "Popular accounts" is a plain sort by follower count, which is shown next to
-- every account so anyone can see why it is listed.

-- ---------------------------------------------------------------------------
-- Profiles: optional header image
-- ---------------------------------------------------------------------------

alter table public.profiles add column header_path text;

alter table public.profiles add constraint profiles_header_path_own_folder
  check (header_path is null
         or header_path ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,64}\.(webp|jpg|png)$'));

grant select (header_path) on public.profiles to anon, authenticated;
grant update (header_path) on public.profiles to authenticated;

-- Explore lists: newest members, and members by follower count.
create index profiles_newest_idx on public.profiles (created_at desc, id desc);
create index profiles_popular_idx on public.profiles (follower_count desc, id desc);

-- my_account() now also returns the header image.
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
    'suspended', p.suspended_at is not null
  )
  from public.profiles p
  where p.id = p_user_id
$$;

-- ---------------------------------------------------------------------------
-- Posts (text only in Stage 4; photos and video arrive in Stage 5)
-- ---------------------------------------------------------------------------

create table public.posts (
  id          uuid primary key default gen_random_uuid(),
  -- Defaults to the caller, and users can't set it themselves (column GRANT below).
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body        text not null,
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz,

  constraint posts_body_valid
    check (char_length(body) between 1 and 5000
           and body ~ '\S'
           and body = regexp_replace(body, '^\s+|\s+$', '', 'g')
           and public.is_clean_text(body, true))
);

comment on table public.posts is 'Text posts. Soft-deleted (deleted_at) so later reposts never point at nothing.';

-- Every feed reads "newest first, then older than (time, id)", which these serve directly.
create index posts_timeline_idx on public.posts (created_at desc, id desc) where deleted_at is null;
create index posts_author_idx on public.posts (author_id, created_at desc, id desc) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- Follows
-- ---------------------------------------------------------------------------

create table public.follows (
  follower_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followee_id),
  constraint follows_not_self check (follower_id <> followee_id)
);

comment on table public.follows is 'Who follows whom. Public, like the follower lists on old forums and blogs.';

create index follows_followee_idx on public.follows (followee_id, created_at desc, follower_id desc);
create index follows_follower_idx on public.follows (follower_id, created_at desc, followee_id desc);

-- ---------------------------------------------------------------------------
-- Privileges and row level security
-- ---------------------------------------------------------------------------

revoke all on public.posts, public.follows from anon, authenticated;

grant select (id, author_id, body, created_at) on public.posts to anon, authenticated;
grant insert (body) on public.posts to authenticated;
-- No UPDATE or DELETE grant: deleting goes through delete_post().

grant select (follower_id, followee_id, created_at) on public.follows to anon, authenticated;
grant insert (followee_id) on public.follows to authenticated;
grant delete on public.follows to authenticated;

alter table public.posts enable row level security;
alter table public.follows enable row level security;

-- The profiles subquery runs under the profiles rules, which hide suspended
-- members, so a suspended member's posts disappear along with their profile.
create policy "Posts are public unless deleted or the author is hidden"
  on public.posts for select
  to anon, authenticated
  using (deleted_at is null
         and exists (select 1 from public.profiles p where p.id = author_id));

create policy "Members post as themselves"
  on public.posts for insert
  to authenticated
  with check (author_id = (select auth.uid()) and (select public.is_active_member()));

create policy "Follows are public"
  on public.follows for select
  to anon, authenticated
  using (true);

create policy "Members follow as themselves, and only visible members"
  on public.follows for insert
  to authenticated
  with check (follower_id = (select auth.uid())
              and (select public.is_active_member())
              and exists (select 1 from public.profiles p where p.id = followee_id));

create policy "Members unfollow for themselves"
  on public.follows for delete
  to authenticated
  using (follower_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Triggers: spam limits and counters
-- ---------------------------------------------------------------------------

create or replace function private.posts_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.posts p
      where p.author_id = new.author_id and p.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'rate_limited' using detail = 'posts';
  end if;
  return new;
end
$$;

create trigger posts_rate_limit
  before insert on public.posts
  for each row execute function private.posts_rate_limit();

create or replace function private.follows_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.follows f
      where f.follower_id = new.follower_id and f.created_at > now() - interval '1 hour') >= 100 then
    raise exception 'rate_limited' using detail = 'follows';
  end if;
  return new;
end
$$;

create trigger follows_rate_limit
  before insert on public.follows
  for each row execute function private.follows_rate_limit();

create or replace function private.posts_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles set post_count = post_count + 1 where id = new.author_id;
  elsif tg_op = 'UPDATE' then
    if old.deleted_at is null and new.deleted_at is not null then
      update public.profiles set post_count = greatest(post_count - 1, 0) where id = new.author_id;
    end if;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null then
      update public.profiles set post_count = greatest(post_count - 1, 0) where id = old.author_id;
    end if;
  end if;
  return null;
end
$$;

create trigger posts_count
  after insert or update of deleted_at or delete on public.posts
  for each row execute function private.posts_count();

create or replace function private.follows_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles set following_count = following_count + 1 where id = new.follower_id;
    update public.profiles set follower_count = follower_count + 1 where id = new.followee_id;
  else
    update public.profiles set following_count = greatest(following_count - 1, 0) where id = old.follower_id;
    update public.profiles set follower_count = greatest(follower_count - 1, 0) where id = old.followee_id;
  end if;
  return null;
end
$$;

create trigger follows_count
  after insert or delete on public.follows
  for each row execute function private.follows_count();

revoke all on all functions in schema private from public;

-- ---------------------------------------------------------------------------
-- Reading: feeds and lists. All of them run with the CALLER's rights
-- (security invoker), so every row still passes the rules above.
--
-- Paging is "older than the last row you have": pass that row's time and id
-- back in. It stays fast at any size and never skips or repeats a post.
-- ---------------------------------------------------------------------------

-- Everyone's posts, newest first.
create or replace function public.public_feed(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, body text, created_at timestamptz,
  author_id uuid, author_username text, author_display_name text, author_avatar_path text
)
language sql
stable
set search_path = ''
as $$
  select po.id, po.body, po.created_at,
         pr.id, pr.username::text, pr.display_name, pr.avatar_path
  from public.posts po
  join public.profiles pr on pr.id = po.author_id
  where p_before_time is null
     or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Posts by the people the caller follows, plus the caller's own, newest first.
create or replace function public.home_feed(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, body text, created_at timestamptz,
  author_id uuid, author_username text, author_display_name text, author_avatar_path text
)
language sql
stable
set search_path = ''
as $$
  select po.id, po.body, po.created_at,
         pr.id, pr.username::text, pr.display_name, pr.avatar_path
  from public.posts po
  join public.profiles pr on pr.id = po.author_id
  where (po.author_id = (select auth.uid())
         or po.author_id in (select f.followee_id from public.follows f where f.follower_id = (select auth.uid())))
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- One member's posts, newest first.
create or replace function public.profile_posts(
  p_author_id uuid,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, body text, created_at timestamptz,
  author_id uuid, author_username text, author_display_name text, author_avatar_path text
)
language sql
stable
set search_path = ''
as $$
  select po.id, po.body, po.created_at,
         pr.id, pr.username::text, pr.display_name, pr.avatar_path
  from public.posts po
  join public.profiles pr on pr.id = po.author_id
  where po.author_id = p_author_id
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- People who follow p_user_id, most recent follow first. listed_at = when they followed.
create or replace function public.followers_of(
  p_user_id uuid,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, f.created_at
  from public.follows f
  join public.profiles pr on pr.id = f.follower_id
  where f.followee_id = p_user_id
    and (p_before_time is null
         or (f.created_at, f.follower_id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by f.created_at desc, f.follower_id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- People p_user_id follows, most recent follow first.
create or replace function public.following_of(
  p_user_id uuid,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, f.created_at
  from public.follows f
  join public.profiles pr on pr.id = f.followee_id
  where f.follower_id = p_user_id
    and (p_before_time is null
         or (f.created_at, f.followee_id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by f.created_at desc, f.followee_id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Members who joined most recently. listed_at = join time.
create or replace function public.newest_members(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, pr.created_at
  from public.profiles pr
  where p_before_time is null
     or (pr.created_at, pr.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
  order by pr.created_at desc, pr.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- Members with the most followers. This is the ONLY ordering used: the raw
-- follower count, shown next to each name. Ties go to whoever has the higher id
-- (arbitrary but stable). Accounts with no followers are not listed.
create or replace function public.popular_members(
  p_before_count integer default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, pr.created_at
  from public.profiles pr
  where pr.follower_count > 0
    and (p_before_count is null
         or (pr.follower_count, pr.id) < (p_before_count, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by pr.follower_count desc, pr.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- ---------------------------------------------------------------------------
-- Writing: deleting a post (posting and following are plain inserts above)
-- ---------------------------------------------------------------------------

-- Deletes one of the caller's own posts. It disappears from every feed at once.
create or replace function public.delete_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.posts
  set deleted_at = now()
  where id = p_post_id and author_id = auth.uid() and deleted_at is null;
  if not found then
    raise exception 'post_not_found';
  end if;
end
$$;

revoke execute on function
  public.public_feed(timestamptz, uuid, integer),
  public.home_feed(timestamptz, uuid, integer),
  public.profile_posts(uuid, timestamptz, uuid, integer),
  public.followers_of(uuid, timestamptz, uuid, integer),
  public.following_of(uuid, timestamptz, uuid, integer),
  public.newest_members(timestamptz, uuid, integer),
  public.popular_members(integer, uuid, integer),
  public.delete_post(uuid)
from public, anon, authenticated;

grant execute on function
  public.public_feed(timestamptz, uuid, integer),
  public.profile_posts(uuid, timestamptz, uuid, integer),
  public.followers_of(uuid, timestamptz, uuid, integer),
  public.following_of(uuid, timestamptz, uuid, integer),
  public.newest_members(timestamptz, uuid, integer),
  public.popular_members(integer, uuid, integer)
to anon, authenticated;

grant execute on function public.home_feed(timestamptz, uuid, integer) to authenticated;
grant execute on function public.delete_post(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: header images
-- ---------------------------------------------------------------------------

-- Public bucket, 3 MB, images only (the website re-encodes to a 1500×500 WebP or JPEG).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('headers', 'headers', true, 3145728, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Members upload headers into their own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'headers'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_active_member())
  );

create policy "Members see their own header files"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'headers' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Members replace their own header files"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'headers' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'headers' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Members delete their own header files"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'headers' and (storage.foldername(name))[1] = (select auth.uid())::text);
