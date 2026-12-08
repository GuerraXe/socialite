-- SociaLite, Stages 5–6: photos and video in posts, likes, comments and replies,
-- reposts and quotes, editing posts, and single-post pages.
--
-- Rules this file enforces IN THE DATABASE (the website is never trusted):
--   * every post is written through create_post() / repost(), always as the caller;
--   * a post's photos/video must already be uploaded into the CALLER's own
--     post-media folder, of an allowed type and size: up to 4 images or 1 video,
--     never both, and each file can belong to only one post;
--   * storage-cost limits: 60 images and 3 videos per member per 24 hours,
--     videos at most 45 MB and 60 seconds, images at most 5 MB;
--   * only the author can edit or delete a post, and only the author can edit
--     or delete a comment (Stage 10 adds moderators);
--   * likes, comments and reposts are written as the caller, only on posts the
--     caller can see, and their counts are kept by triggers, never by the browser;
--   * replies are one level deep: a reply always belongs to a top-level comment
--     of the same post;
--   * spam limits per member per hour: 300 likes and 60 comments (posts and
--     reposts share the existing 30 per hour).

-- ---------------------------------------------------------------------------
-- Posts: reposts, quotes, editing and counters
-- ---------------------------------------------------------------------------

alter table public.posts
  -- The post this one reposts (is_repost) or quotes (a post with its own words).
  -- Hard deletes only happen when an account is deleted; then this becomes null
  -- and a pure repost simply stops being shown.
  add column repost_of_id uuid references public.posts (id) on delete set null,
  -- true = a plain repost (no words of its own). false with repost_of_id = a quote.
  add column is_repost boolean not null default false,
  add column edited_at timestamptz,
  add column like_count integer not null default 0,
  add column comment_count integer not null default 0,
  add column repost_count integer not null default 0;

-- The text may now be empty, for a photo-only post or a plain repost.
-- create_post() and edit_post() make sure a post always has words, media or a target.
alter table public.posts drop constraint posts_body_valid;
alter table public.posts add constraint posts_body_valid
  check (body = ''
         or (char_length(body) between 1 and 5000
             and body ~ '\S'
             and body = regexp_replace(body, '^\s+|\s+$', '', 'g')
             and public.is_clean_text(body, true)));

alter table public.posts add constraint posts_repost_has_no_words
  check (not is_repost or body = '');

-- One plain repost per member per post.
create unique index posts_one_repost_idx on public.posts (author_id, repost_of_id)
  where is_repost and deleted_at is null;
create index posts_repost_of_idx on public.posts (repost_of_id) where repost_of_id is not null;

-- Posting now goes through create_post() and repost(), never a direct insert.
drop policy "Members post as themselves" on public.posts;
revoke insert (body) on public.posts from authenticated;

grant select (repost_of_id, is_repost, edited_at, like_count, comment_count, repost_count)
  on public.posts to anon, authenticated;

-- True when anyone may currently see this post: not deleted, and its author is
-- not suspended. Used by the security-definer functions below, which bypass RLS.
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
  )
$$;

-- A plain repost stands for its original: liking, quoting or reposting it acts
-- on the original instead. Returns null when nothing visible is found.
create or replace function private.resolve_post(p_post_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id
  from public.posts po
  join public.posts t on t.id = case when po.is_repost then po.repost_of_id else po.id end
  where po.id = p_post_id
    and po.deleted_at is null
    and private.post_is_visible(t.id)
$$;

-- "N posts" on a profile counts what a member wrote: plain reposts don't count.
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
    if old.deleted_at is null and new.deleted_at is not null and not new.is_repost then
      update public.profiles set post_count = greatest(post_count - 1, 0) where id = new.author_id;
    end if;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null and not old.is_repost then
      update public.profiles set post_count = greatest(post_count - 1, 0) where id = old.author_id;
    end if;
  end if;
  return null;
end
$$;

-- repost_count = live plain reposts plus live quotes of a post.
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
    if old.deleted_at is null and new.deleted_at is not null and new.repost_of_id is not null then
      update public.posts set repost_count = greatest(repost_count - 1, 0) where id = new.repost_of_id;
    end if;
  elsif tg_op = 'DELETE' then
    if old.deleted_at is null and old.repost_of_id is not null then
      update public.posts set repost_count = greatest(repost_count - 1, 0) where id = old.repost_of_id;
    end if;
  end if;
  return null;
end
$$;

create trigger posts_reposts_count
  after insert or update of deleted_at or delete on public.posts
  for each row execute function private.reposts_count();

-- ---------------------------------------------------------------------------
-- Post media: photos and video, stored in the post-media bucket
-- ---------------------------------------------------------------------------

create table public.post_media (
  id           uuid primary key default gen_random_uuid(),
  post_id      uuid not null references public.posts (id) on delete cascade,
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  storage_path text not null unique,
  kind         text not null,
  mime_type    text not null,
  width        integer not null,
  height       integer not null,
  bytes        bigint not null,
  duration_ms  integer,
  alt_text     text,
  position     smallint not null,
  created_at   timestamptz not null default now(),

  unique (post_id, position),
  constraint post_media_kind check (
    (kind = 'image' and mime_type in ('image/webp', 'image/jpeg') and bytes <= 5242880 and duration_ms is null)
    or (kind = 'video' and mime_type in ('video/mp4', 'video/webm') and bytes <= 47185920
        and duration_ms between 1 and 60500)),
  constraint post_media_size check (bytes > 0 and width between 1 and 8192 and height between 1 and 8192),
  constraint post_media_position check (position between 0 and 3),
  constraint post_media_own_folder
    check (storage_path ~ ('^' || owner_id::text || '/[A-Za-z0-9_-]{1,64}\.(webp|jpg|mp4|webm)$')),
  constraint post_media_alt_valid
    check (alt_text is null
           or (char_length(alt_text) between 1 and 1000
               and alt_text = regexp_replace(alt_text, '^\s+|\s+$', '', 'g')
               and public.is_clean_text(alt_text, false)))
);

comment on table public.post_media is
  'Photos (up to 4) or one video per post. Rows are kept when a post is deleted, so the daily upload limits still count them; the files themselves are removed.';

create index post_media_post_idx on public.post_media (post_id, position);
create index post_media_owner_idx on public.post_media (owner_id, created_at desc);

revoke all on public.post_media from anon, authenticated;
grant select (id, post_id, storage_path, kind, mime_type, width, height, duration_ms, alt_text, position)
  on public.post_media to anon, authenticated;
-- No insert/update/delete grants: media is attached only by create_post().

alter table public.post_media enable row level security;

create policy "Media is visible when its post is"
  on public.post_media for select
  to anon, authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

-- ---------------------------------------------------------------------------
-- Likes
-- ---------------------------------------------------------------------------

create table public.likes (
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  post_id    uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create index likes_post_idx on public.likes (post_id, created_at desc);

revoke all on public.likes from anon, authenticated;
grant select (user_id, post_id, created_at) on public.likes to anon, authenticated;
grant insert (post_id) on public.likes to authenticated;
grant delete on public.likes to authenticated;

alter table public.likes enable row level security;

create policy "Likes are visible when their post is"
  on public.likes for select
  to anon, authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

-- Plain reposts can't be liked: the website likes the original instead.
create policy "Members like visible posts as themselves"
  on public.likes for insert
  to authenticated
  with check (user_id = (select auth.uid())
              and (select public.is_active_member())
              and exists (select 1 from public.posts p where p.id = post_id and not p.is_repost));

create policy "Members remove their own likes"
  on public.likes for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Comments and replies
-- ---------------------------------------------------------------------------

create table public.comments (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts (id) on delete cascade,
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  -- null = a comment on the post; otherwise the top-level comment this replies to.
  parent_id   uuid references public.comments (id) on delete cascade,
  body        text not null,
  created_at  timestamptz not null default now(),
  edited_at   timestamptz,
  deleted_at  timestamptz,
  reply_count integer not null default 0,

  constraint comments_body_valid
    check (char_length(body) between 1 and 2000
           and body ~ '\S'
           and body = regexp_replace(body, '^\s+|\s+$', '', 'g')
           and public.is_clean_text(body, true))
);

comment on table public.comments is
  'Comments on posts, oldest first. Replies are one level deep. Deleting a comment also deletes the replies under it.';

create index comments_thread_idx on public.comments (post_id, parent_id, created_at, id) where deleted_at is null;
create index comments_parent_idx on public.comments (parent_id) where parent_id is not null;
create index comments_author_idx on public.comments (author_id, created_at desc);

revoke all on public.comments from anon, authenticated;
grant select (id, post_id, author_id, parent_id, body, created_at, edited_at, reply_count)
  on public.comments to anon, authenticated;
grant insert (post_id, parent_id, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
-- No DELETE grant: deleting goes through delete_comment().

alter table public.comments enable row level security;

create policy "Comments are public while they and their post are visible"
  on public.comments for select
  to anon, authenticated
  using (deleted_at is null
         and exists (select 1 from public.profiles pr where pr.id = author_id)
         and exists (select 1 from public.posts p where p.id = post_id));

create policy "Members comment as themselves on visible posts"
  on public.comments for insert
  to authenticated
  with check (author_id = (select auth.uid())
              and (select public.is_active_member())
              and exists (select 1 from public.posts p where p.id = post_id and not p.is_repost));

create policy "Members edit their own comments"
  on public.comments for update
  to authenticated
  using (author_id = (select auth.uid()) and deleted_at is null and (select public.is_active_member()))
  with check (author_id = (select auth.uid()));

-- A reply must answer a live top-level comment on the same post.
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
  if not found or parent.deleted_at is not null or parent.post_id <> new.post_id or parent.parent_id is not null then
    raise exception 'comment_not_found';
  end if;
  return new;
end
$$;

create trigger comments_check_parent
  before insert on public.comments
  for each row execute function private.comments_check_parent();

-- Editing stamps edited_at; nothing else about a comment can change.
create or replace function private.comments_touch_edited()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    new.edited_at := now();
  end if;
  return new;
end
$$;

create trigger comments_touch_edited
  before update of body on public.comments
  for each row execute function private.comments_touch_edited();

-- ---------------------------------------------------------------------------
-- Triggers: spam limits and counters for likes and comments
-- ---------------------------------------------------------------------------

create or replace function private.likes_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.likes l
      where l.user_id = new.user_id and l.created_at > now() - interval '1 hour') >= 300 then
    raise exception 'rate_limited' using detail = 'likes';
  end if;
  return new;
end
$$;

create trigger likes_rate_limit
  before insert on public.likes
  for each row execute function private.likes_rate_limit();

create or replace function private.comments_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.comments c
      where c.author_id = new.author_id and c.created_at > now() - interval '1 hour') >= 60 then
    raise exception 'rate_limited' using detail = 'comments';
  end if;
  return new;
end
$$;

create trigger comments_rate_limit
  before insert on public.comments
  for each row execute function private.comments_rate_limit();

create or replace function private.likes_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.posts set like_count = like_count + 1 where id = new.post_id;
  else
    update public.posts set like_count = greatest(like_count - 1, 0) where id = old.post_id;
  end if;
  return null;
end
$$;

create trigger likes_count
  after insert or delete on public.likes
  for each row execute function private.likes_count();

-- comment_count counts every live comment and reply on a post;
-- reply_count counts the live replies under one comment.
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

create trigger comments_count
  after insert or update of deleted_at or delete on public.comments
  for each row execute function private.comments_count();

revoke all on all functions in schema private from public;

-- ---------------------------------------------------------------------------
-- Reading: one post as JSON, feeds, a single post, comments.
-- All run with the CALLER's rights (security invoker), so every row passes RLS.
-- ---------------------------------------------------------------------------

-- One post with everything a card needs, or null if the caller can't see it.
create or replace function public.post_card_flat(p_post_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', po.id,
    'body', po.body,
    'created_at', po.created_at,
    'edited_at', po.edited_at,
    'is_repost', po.is_repost,
    'repost_of_id', po.repost_of_id,
    'like_count', po.like_count,
    'comment_count', po.comment_count,
    'repost_count', po.repost_count,
    'liked_by_me', exists (select 1 from public.likes l
                           where l.post_id = po.id and l.user_id = (select auth.uid())),
    'reposted_by_me', exists (select 1 from public.posts r
                              where r.repost_of_id = po.id and r.is_repost and r.author_id = (select auth.uid())),
    'author', jsonb_build_object('id', pr.id, 'username', pr.username::text,
                                 'display_name', pr.display_name, 'avatar_path', pr.avatar_path),
    'media', coalesce((select jsonb_agg(jsonb_build_object(
                                 'id', m.id, 'path', m.storage_path, 'kind', m.kind, 'mime_type', m.mime_type,
                                 'width', m.width, 'height', m.height, 'duration_ms', m.duration_ms,
                                 'alt_text', m.alt_text) order by m.position)
                       from public.post_media m where m.post_id = po.id), '[]'::jsonb)
  )
  from public.posts po
  join public.profiles pr on pr.id = po.author_id
  where po.id = p_post_id
$$;

-- The same, plus the quoted post as "original" (null if it is gone).
create or replace function public.post_card_quote(p_post_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select c || jsonb_build_object(
    'original', case when (c ->> 'repost_of_id') is null then null
                     else public.post_card_flat((c ->> 'repost_of_id')::uuid) end)
  from (select public.post_card_flat(p_post_id) as c) s
  where c is not null
$$;

-- A full card. A plain repost embeds the reposted post with ITS quoted post,
-- so "bob reposted alice's quote of carol" shows all three. (Plain reposts
-- always point at a non-repost, so this is never deeper than that.)
create or replace function public.post_card(p_post_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select c || jsonb_build_object(
    'original', case when (c ->> 'repost_of_id') is null then null
                     when (c ->> 'is_repost')::boolean then public.post_card_quote((c ->> 'repost_of_id')::uuid)
                     else public.post_card_flat((c ->> 'repost_of_id')::uuid) end)
  from (select public.post_card_flat(p_post_id) as c) s
  where c is not null
$$;

-- Feeds return (id, created_at) for paging, plus the card. A plain repost whose
-- original is gone is left out.
drop function public.public_feed(timestamptz, uuid, integer);
drop function public.home_feed(timestamptz, uuid, integer);
drop function public.profile_posts(uuid, timestamptz, uuid, integer);

create function public.public_feed(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, card jsonb)
language sql
stable
set search_path = ''
as $$
  select po.id, po.created_at, public.post_card(po.id)
  from public.posts po
  where (not po.is_repost or exists (select 1 from public.posts o where o.id = po.repost_of_id))
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

create function public.home_feed(
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, card jsonb)
language sql
stable
set search_path = ''
as $$
  select po.id, po.created_at, public.post_card(po.id)
  from public.posts po
  where (po.author_id = (select auth.uid())
         or po.author_id in (select f.followee_id from public.follows f where f.follower_id = (select auth.uid())))
    and (not po.is_repost or exists (select 1 from public.posts o where o.id = po.repost_of_id))
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

create function public.profile_posts(
  p_author_id uuid,
  p_before_time timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns table (id uuid, created_at timestamptz, card jsonb)
language sql
stable
set search_path = ''
as $$
  select po.id, po.created_at, public.post_card(po.id)
  from public.posts po
  where po.author_id = p_author_id
    and (not po.is_repost or exists (select 1 from public.posts o where o.id = po.repost_of_id))
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- One post for its own page (#/p/<id>), or null if it doesn't exist or is hidden.
create or replace function public.get_post(p_post_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select public.post_card(p_post_id)
$$;

-- Comments on a post (p_parent_id null) or replies to one comment, OLDEST first,
-- like an old forum thread. Paging is "newer than the last row you have".
create or replace function public.post_comments(
  p_post_id uuid,
  p_parent_id uuid default null,
  p_after_time timestamptz default null,
  p_after_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid, post_id uuid, parent_id uuid, body text, created_at timestamptz, edited_at timestamptz,
  reply_count integer, author_id uuid, author_username text, author_display_name text, author_avatar_path text
)
language sql
stable
set search_path = ''
as $$
  select c.id, c.post_id, c.parent_id, c.body, c.created_at, c.edited_at, c.reply_count,
         pr.id, pr.username::text, pr.display_name, pr.avatar_path
  from public.comments c
  join public.profiles pr on pr.id = c.author_id
  where c.post_id = p_post_id
    and c.parent_id is not distinct from p_parent_id
    and (p_after_time is null
         or (c.created_at, c.id) > (p_after_time, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  order by c.created_at, c.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

-- ---------------------------------------------------------------------------
-- Writing: posts, reposts, editing, deleting, comments
-- ---------------------------------------------------------------------------

-- Publishes a post as the caller: words, up to 4 photos or 1 video, and
-- optionally a quoted post. p_media is a list of
--   { "path", "kind": "image"|"video", "width", "height", "duration_ms"?, "alt_text"? }
-- for files the caller has ALREADY uploaded into post-media/<their id>/.
-- The file type and size are read from Storage itself, not from the browser.
create or replace function public.create_post(
  p_body text default '',
  p_media jsonb default '[]'::jsonb,
  p_quote_of uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_body text := coalesce(p_body, '');
  v_media jsonb := coalesce(p_media, '[]'::jsonb);
  v_images integer;
  v_videos integer;
  v_target uuid;
  v_post uuid;
  v_item jsonb;
  v_meta jsonb;
  v_mime text;
  v_kind text;
  v_alt text;
  v_pos integer := 0;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() then
    raise exception 'not_allowed';
  end if;

  if jsonb_typeof(v_media) <> 'array' then
    raise exception 'media_invalid';
  end if;
  select count(*) filter (where e ->> 'kind' = 'image'),
         count(*) filter (where e ->> 'kind' = 'video')
    into v_images, v_videos
  from jsonb_array_elements(v_media) e;
  if v_images + v_videos <> jsonb_array_length(v_media)
     or v_images > 4 or v_videos > 1 or (v_images > 0 and v_videos > 0) then
    raise exception 'media_invalid';
  end if;
  if v_body = '' and v_images + v_videos = 0 then
    raise exception 'invalid_post';
  end if;

  -- Storage-cost limits, counted over the last 24 hours (deleted posts included).
  if v_images > 0 and (select count(*) from public.post_media m
                       where m.owner_id = v_uid and m.kind = 'image'
                         and m.created_at > now() - interval '1 day') + v_images > 60 then
    raise exception 'rate_limited' using detail = 'images';
  end if;
  if v_videos > 0 and (select count(*) from public.post_media m
                       where m.owner_id = v_uid and m.kind = 'video'
                         and m.created_at > now() - interval '1 day') + v_videos > 3 then
    raise exception 'rate_limited' using detail = 'videos';
  end if;

  if p_quote_of is not null then
    v_target := private.resolve_post(p_quote_of);
    if v_target is null then
      raise exception 'post_not_found';
    end if;
  end if;

  insert into public.posts (author_id, body, repost_of_id)
  values (v_uid, v_body, v_target)
  returning id into v_post;

  for v_item in select e from jsonb_array_elements(v_media) e loop
    -- The file must really be in Storage, in this member's own folder (the
    -- post_media_own_folder check), and not attached to another post (unique path).
    select o.metadata into v_meta
    from storage.objects o
    where o.bucket_id = 'post-media' and o.name = v_item ->> 'path';
    if not found then
      raise exception 'media_not_uploaded';
    end if;
    v_kind := v_item ->> 'kind';
    v_mime := lower(coalesce(v_meta ->> 'mimetype', ''));
    if (v_kind = 'image') <> (v_mime like 'image/%') then
      raise exception 'media_invalid';
    end if;
    v_alt := nullif(regexp_replace(coalesce(v_item ->> 'alt_text', ''), '^\s+|\s+$', '', 'g'), '');
    begin
      insert into public.post_media
        (post_id, owner_id, storage_path, kind, mime_type, width, height, bytes, duration_ms, alt_text, position)
      values
        (v_post, v_uid, v_item ->> 'path', v_kind, v_mime,
         (v_item ->> 'width')::integer, (v_item ->> 'height')::integer,
         (v_meta ->> 'size')::bigint,
         case when v_kind = 'video' then (v_item ->> 'duration_ms')::integer end,
         v_alt, v_pos);
    exception
      when check_violation or not_null_violation or unique_violation or invalid_text_representation
           or numeric_value_out_of_range then
        raise exception 'media_invalid';
    end;
    v_pos := v_pos + 1;
  end loop;

  return v_post;
end
$$;

-- Reposts a post as the caller (a plain repost of a repost reposts the
-- original). Doing it twice is harmless: the existing repost is returned.
create or replace function public.repost(p_post_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_target uuid;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() then
    raise exception 'not_allowed';
  end if;
  v_target := private.resolve_post(p_post_id);
  if v_target is null then
    raise exception 'post_not_found';
  end if;
  select p.id into v_id from public.posts p
  where p.author_id = v_uid and p.repost_of_id = v_target and p.is_repost and p.deleted_at is null;
  if found then
    return v_id;
  end if;
  begin
    insert into public.posts (author_id, body, repost_of_id, is_repost)
    values (v_uid, '', v_target, true)
    returning id into v_id;
  exception when unique_violation then
    -- Another tab reposted it at the same moment.
    select p.id into v_id from public.posts p
    where p.author_id = v_uid and p.repost_of_id = v_target and p.is_repost and p.deleted_at is null;
  end;
  return v_id;
end
$$;

-- Removes the caller's plain repost of a post (or of the post a repost points to).
create or replace function public.undo_repost(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_target uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select case when p.is_repost then p.repost_of_id else p.id end into v_target
  from public.posts p where p.id = p_post_id;
  update public.posts
  set deleted_at = now()
  where author_id = v_uid and repost_of_id = v_target and is_repost and deleted_at is null;
end
$$;

-- Changes the words of one of the caller's own posts. Photos and video stay as
-- they are. A post must keep words or media; plain reposts have no words to edit.
create or replace function public.edit_post(p_post_id uuid, p_body text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_post public.posts;
  v_body text := coalesce(p_body, '');
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.is_active_member() then
    raise exception 'not_allowed';
  end if;
  select * into v_post from public.posts p
  where p.id = p_post_id and p.author_id = v_uid and p.deleted_at is null and not p.is_repost
  for update;
  if not found then
    raise exception 'post_not_found';
  end if;
  if v_post.body = v_body then
    return v_post.edited_at;
  end if;
  if v_body = '' and not exists (select 1 from public.post_media m where m.post_id = p_post_id) then
    raise exception 'invalid_post';
  end if;
  update public.posts set body = v_body, edited_at = now() where id = p_post_id;
  return now();
end
$$;

-- Deletes one of the caller's own posts (soft delete, so reposts and comments
-- vanish with it). Returns the post's media paths, which the website then
-- removes from Storage (SQL can't delete Storage files).
drop function public.delete_post(uuid);

create function public.delete_post(p_post_id uuid)
returns text[]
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
  return coalesce((select array_agg(m.storage_path order by m.position)
                   from public.post_media m where m.post_id = p_post_id), '{}');
end
$$;

-- Deletes one of the caller's own comments, and the replies under it.
create or replace function public.delete_comment(p_comment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.comments
  set deleted_at = now()
  where id = p_comment_id and author_id = auth.uid() and deleted_at is null;
  if not found then
    raise exception 'comment_not_found';
  end if;
  update public.comments set deleted_at = now() where parent_id = p_comment_id and deleted_at is null;
end
$$;

revoke execute on function
  public.post_card_flat(uuid),
  public.post_card_quote(uuid),
  public.post_card(uuid),
  public.public_feed(timestamptz, uuid, integer),
  public.home_feed(timestamptz, uuid, integer),
  public.profile_posts(uuid, timestamptz, uuid, integer),
  public.get_post(uuid),
  public.post_comments(uuid, uuid, timestamptz, uuid, integer),
  public.create_post(text, jsonb, uuid),
  public.repost(uuid),
  public.undo_repost(uuid),
  public.edit_post(uuid, text),
  public.delete_post(uuid),
  public.delete_comment(uuid)
from public, anon, authenticated;

grant execute on function
  public.post_card_flat(uuid),
  public.post_card_quote(uuid),
  public.post_card(uuid),
  public.public_feed(timestamptz, uuid, integer),
  public.profile_posts(uuid, timestamptz, uuid, integer),
  public.get_post(uuid),
  public.post_comments(uuid, uuid, timestamptz, uuid, integer)
to anon, authenticated;

grant execute on function
  public.home_feed(timestamptz, uuid, integer),
  public.create_post(text, jsonb, uuid),
  public.repost(uuid),
  public.undo_repost(uuid),
  public.edit_post(uuid, text),
  public.delete_post(uuid),
  public.delete_comment(uuid)
to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: post media
-- ---------------------------------------------------------------------------

-- Public bucket, 45 MB per file (Supabase Free allows 50 MB). Only the types the
-- website produces: re-encoded WebP/JPEG photos, and MP4/WebM video. PNG, GIF and
-- SVG are never stored; the website converts photos before uploading.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-media', 'post-media', true, 47185920,
        array['image/webp', 'image/jpeg', 'video/mp4', 'video/webm'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Members upload post media into their own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'post-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_active_member())
  );

create policy "Members see their own post media files"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'post-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Members delete their own post media files"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'post-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
-- No UPDATE policy: a media file is never replaced in place.
