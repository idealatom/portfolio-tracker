begin;

-- One instance holds one portfolio, and the server that owns this database is the only thing that connects to it.
-- Access is a password the server checks, so invitations, the operator, per-user activation, row-level security, the
-- platform roles and the hosted project's storage limit all leave. Rows keep their owner_id: it names the instance's
-- single portfolio, which is created here.

do $$ declare r record; begin
  for r in select tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity loop
    execute format('alter table public.%I disable row level security', r.relname);
  end loop;
end $$;

drop function public.bootstrap_operator(uuid);
drop function public.issue_invitation(uuid,text);
drop function public.redeem_invitation(uuid,text);
drop function public.get_operator_status(uuid);
drop function public.get_profile(uuid);
drop function public.is_active_owner(uuid);
drop table public.invitations;
drop table public.app_limits;

alter table public.profiles
  drop constraint profiles_id_fkey,
  drop column activated,
  drop column is_operator,
  alter column id set default gen_random_uuid();
insert into public.profiles(id) select gen_random_uuid() where not exists(select 1 from public.profiles);

-- The server is the only caller, so there is no role left to check; the functions that call this keep working.
create or replace function public.require_service() returns void
language plpgsql immutable set search_path = public,pg_temp as $$ begin end $$;

create or replace function public.authorize_owner(p_owner_id uuid) returns void
language plpgsql stable set search_path = public,pg_temp as $$
begin
  if not exists(select 1 from profiles where id = p_owner_id) then raise exception 'FORBIDDEN'; end if;
end $$;

-- Storage is the operator's own disk now: nothing stops recording history as the database grows.
create or replace function public.storage_pressure() returns boolean
language sql immutable set search_path = public,pg_temp as $$ select false $$;

-- The same function without the signed-in user as its default owner.
drop function public.get_portfolio(uuid,timestamptz,timestamptz,boolean);
create function public.get_portfolio(p_owner_id uuid,p_history_from timestamptz default now()-interval '365 days',p_history_to timestamptz default now(),p_history_details boolean default false) returns jsonb
language plpgsql stable set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  return jsonb_build_object(
    'version',(select version from profiles where id=p_owner_id),
    'settings',(select settings from profiles where id=p_owner_id),
    'accounts',coalesce((select jsonb_agg(data order by id) from accounts where owner_id=p_owner_id),'[]'),
    'positions',coalesce((select jsonb_agg(data order by id) from positions where owner_id=p_owner_id),'[]'),
    'instruments',coalesce((select jsonb_agg(i.data order by i.id) from instruments i),'[]') || coalesce((select jsonb_agg(i) from profiles p,jsonb_array_elements(p.restored_instruments) i where p.id=p_owner_id and not exists(select 1 from instruments s where s.id=i->>'id')),'[]'),
    'quotes',coalesce((select jsonb_agg(q.data order by q.id) from quotes q where q.data->>'kind'='fx' or exists(select 1 from positions p where p.owner_id=p_owner_id and p.data->>'instrumentId'=q.data->>'instrumentId')),'[]'),
    'observations',coalesce((select jsonb_agg(data order by observed_at) from observations where owner_id=p_owner_id),'[]'),
    'snapshots',coalesce((select jsonb_agg(s.data || jsonb_build_object('items',case when p_history_details then coalesce((select jsonb_agg(si.data order by si.item_key) from snapshot_items si where si.snapshot_id=s.id),'[]'::jsonb) else '[]'::jsonb end) order by s.timestamp) from snapshots s where s.owner_id=p_owner_id and (p_history_from is null or s.timestamp>=p_history_from) and (p_history_to is null or s.timestamp<=p_history_to)),'[]')
  );
end $$;

create or replace function public.due_users(p_limit integer default 1) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare result jsonb;
begin
  with candidates as (
    select id from profiles p where not exists(select 1 from refresh_runs r where r.owner_id=p.id and r.status='running' and r.lease_until>now())
      and (last_dispatch_at is null or last_dispatch_at<now()-interval '5 minutes')
    order by last_dispatch_at nulls first,id limit least(greatest(p_limit,1),10) for update skip locked
  ), selected as (
    update profiles p set last_dispatch_at=now() from candidates c where p.id=c.id returning p.id,p.last_daily_at
  ) select coalesce(jsonb_agg(jsonb_build_object('ownerId',id,'dailyDue',(now() at time zone 'UTC')::time>='00:10'::time and (last_daily_at is null or (last_daily_at at time zone 'UTC')::date<(now() at time zone 'UTC')::date))),'[]') into result from selected;
  return result;
end $$;

create or replace function public.resolve_agent_token(p_token_hash text) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare token agent_tokens;
begin
  select t.* into token from agent_tokens t where t.token_hash=p_token_hash;
  if not found then return null; end if;
  if token.last_used_at is null or token.last_used_at<now()-interval '1 minute' then
    update agent_tokens set last_used_at=now() where id=token.id;
  end if;
  return jsonb_build_object('id',token.id,'ownerId',token.owner_id,'access',token.access);
end $$;

-- What the settings page shows about the instance itself.
create function public.get_system_status() returns jsonb
language plpgsql stable set search_path = public,pg_temp as $$
declare budget browser_budget; today date:=(now() at time zone 'UTC')::date;
begin
  select * into budget from browser_budget where day=today;
  return jsonb_build_object('databaseBytes',pg_database_size(current_database()),
    'browser',jsonb_build_object('day',today,'chargedSeconds',coalesce(budget.charged_seconds,0),'manualSeconds',coalesce(budget.manual_seconds,0),
      'syncs',(select count(*) from browser_attempts where day=today)));
end $$;

-- A browser that signed in with the password holds a random token in a cookie. Only a hash is stored, and the
-- server mixes the password into it, so changing the password ends every session.
create table public.sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create function public.session_owner() returns uuid
language sql stable set search_path = public,pg_temp as $$ select id from profiles order by created_at, id limit 1 $$;

create function public.create_session(p_token_hash text) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
begin
  delete from sessions where expires_at<=now();
  insert into sessions(token_hash,expires_at) values(p_token_hash,now()+interval '90 days');
  return jsonb_build_object('ownerId',session_owner());
end $$;

-- A session in use stays signed in: its 90 days restart, at most once an hour so reads stay reads.
create function public.resolve_session(p_token_hash text) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare session sessions;
begin
  select * into session from sessions where token_hash=p_token_hash and expires_at>now();
  if not found then return null; end if;
  if session.last_used_at<now()-interval '1 hour' then
    update sessions set last_used_at=now(),expires_at=now()+interval '90 days' where token_hash=p_token_hash;
  end if;
  return jsonb_build_object('ownerId',session_owner());
end $$;

create function public.end_session(p_token_hash text) returns void
language sql set search_path = public,pg_temp as $$ delete from sessions where token_hash=p_token_hash $$;

create function public.end_all_sessions() returns void
language sql set search_path = public,pg_temp as $$ delete from sessions where true $$;

drop schema auth cascade;
drop owned by anon, authenticated, service_role;
drop role anon;
drop role authenticated;
drop role service_role;

commit;
