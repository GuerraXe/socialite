-- Stage 8: search.
--
-- Two reading functions, both run with the CALLER's rights (not security
-- definer), so every existing rule still applies to the results: blocked
-- members, suspended or banned members, people who hid themselves from
-- signed-out visitors, and removed or deleted posts never show up.
--
-- * search_members: people whose username or display name contains the words
--   typed. Order, stated on screen: exact username, then usernames starting
--   with it, then display names starting with it, then any other match; ties
--   by follower count. At most 50 results (type more to narrow it down).
-- * search_posts: posts containing every word typed (a word also matches longer
--   words starting with it: "paint" finds "painting"). Newest first, paged like
--   every other feed. A #hashtag is searched as the word itself.
--
-- No new columns are added, so the privacy audit (what visitors can read) is
-- unchanged. Indexes keep both fast as the site grows.

create extension if not exists pg_trgm with schema extensions;

-- People: makes "contains" searches on names fast.
create index if not exists profiles_username_trgm_idx
  on public.profiles using gin (lower(username::text) extensions.gin_trgm_ops);
create index if not exists profiles_display_name_trgm_idx
  on public.profiles using gin (lower(coalesce(display_name, '')) extensions.gin_trgm_ops);

-- Posts: full-text index on the words of each post. 'simple' treats every
-- language the same (no English-only word stemming).
create index if not exists posts_search_idx
  on public.posts using gin (to_tsvector('simple'::regconfig, body));

-- Turns what someone typed into a full-text query: each word must appear,
-- and may be the start of a longer word. Up to 8 words; anything that isn't a
-- letter, digit or underscore separates words (so "#art" searches "art").
-- Returns null when nothing searchable was typed.
create or replace function public.search_query(p_text text)
returns tsquery
language sql
immutable
set search_path = ''
as $$
  select case when count(*) = 0 then null
              else to_tsquery('simple'::regconfig, string_agg(quote_literal(w) || ':*', ' & '))
         end
  from (
    select w from regexp_split_to_table(lower(left(coalesce(p_text, ''), 200)), '[^[:alnum:]_]+') as w
    where w <> ''
    limit 8
  ) words
$$;

create or replace function public.search_members(
  p_query text,
  p_limit integer default 30
)
returns table (
  id uuid, username text, display_name text, bio text, avatar_path text, created_at timestamptz,
  post_count integer, follower_count integer, following_count integer, listed_at timestamptz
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
  )
  select pr.id, pr.username::text, pr.display_name, pr.bio, pr.avatar_path, pr.created_at,
         pr.post_count, pr.follower_count, pr.following_count, pr.created_at
  from public.profiles pr, q
  where q.t <> ''
    and (lower(pr.username::text) like '%' || q.t || '%'
         or lower(coalesce(pr.display_name, '')) like '%' || q.t || '%')
  order by
    case when lower(pr.username::text) = q.raw then 0
         when lower(pr.username::text) like q.t || '%' then 1
         when lower(coalesce(pr.display_name, '')) like q.t || '%' then 2
         else 3 end,
    pr.follower_count desc,
    pr.username::text
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
$$;

create or replace function public.search_posts(
  p_query text,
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
  where to_tsvector('simple'::regconfig, po.body) @@ public.search_query(p_query)
    and (p_before_time is null
         or (po.created_at, po.id) < (p_before_time, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  order by po.created_at desc, po.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

revoke execute on function
  public.search_query(text),
  public.search_members(text, integer),
  public.search_posts(text, timestamptz, uuid, integer)
from public, anon, authenticated;

grant execute on function
  public.search_query(text),
  public.search_members(text, integer),
  public.search_posts(text, timestamptz, uuid, integer)
to anon, authenticated;
