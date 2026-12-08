-- TEST ONLY. A minimal stand-in for the parts of a Supabase database that our
-- migrations rely on, so they can run inside PGlite (Postgres compiled to
-- WebAssembly) during `npm test`. Never apply this to a real project.
--
-- It copies Supabase's important defaults on purpose, especially that new
-- tables and functions in "public" are granted to anon/authenticated
-- automatically. That way a migration that forgets a REVOKE fails the tests
-- here exactly as it would be exposed on the real service.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema extensions;
create schema auth;
create schema storage;

grant usage on schema public, extensions to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema storage to anon, authenticated, service_role;

-- Supabase's default privileges for objects created by the migration role.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- auth.users (only the columns we use) and auth.uid() as Supabase defines it.
create table auth.users (
  id uuid primary key,
  created_at timestamptz not null default now(),
  is_anonymous boolean not null default false
);

create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ),
    ''
  )::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- Storage tables (only the columns our policies use) and storage.foldername().
-- Bucket size and file-type limits are enforced by the Storage server, not by
-- Postgres, so they can't be tested here.
create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid,
  -- Set by the Storage server once a file is uploaded: size, mimetype, eTag, ...
  metadata jsonb,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant all on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;

create function storage.foldername(name text) returns text[]
language plpgsql immutable
as $$
declare
  _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1 : array_length(_parts, 1) - 1];
end
$$;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;

-- Supabase creates this publication for Realtime ("Postgres Changes"); tables
-- added to it send their new rows to subscribed browsers (after the row rules).
create publication supabase_realtime;

set search_path = "$user", public, extensions;
