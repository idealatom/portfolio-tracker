-- The migrations that follow were written for a hosted, multi-user database whose platform supplied these roles and
-- the auth schema. A plain PostgreSQL has neither, so this file provides them for those migrations to refer to;
-- 20261118090000_single_user.sql removes them again once nothing depends on them.
do $$ declare name text; begin
  foreach name in array array['anon','authenticated','service_role'] loop
    if not exists(select 1 from pg_roles where rolname = name) then execute format('create role %I', name); end if;
  end loop;
end $$;
create schema if not exists auth;
create table if not exists auth.users(id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select 'service_role'::text $$;
