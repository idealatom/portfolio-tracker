begin;

-- JSON preserves decimal strings at the API boundary; generated numeric columns
-- give PostgreSQL exact values without maintaining a second mutable copy.
create function public.valid_decimal(value jsonb, signed boolean default false)
returns boolean language sql immutable as $$
  select value is null or value = 'null'::jsonb or
    (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 160 and
     (value #>> '{}') ~ case when signed then '^-?[0-9]+(\.[0-9]+)?$' else '^[0-9]+(\.[0-9]+)?$' end)
$$;

create table public.profiles (
  id uuid primary key references auth.users(id),
  activated boolean not null default false,
  is_operator boolean not null default false,
  version bigint not null default 0 check (version >= 0),
  settings jsonb not null default '{"timezone":"UTC","observationStartedAt":null}',
  restored_instruments jsonb not null default '[]',
  last_refresh_at timestamptz,
  last_dispatch_at timestamptz,
  last_daily_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  issued_by uuid not null references public.profiles(id),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id),
  used_at timestamptz,
  check ((used_by is null) = (used_at is null))
);

create table public.app_limits (
  singleton boolean primary key default true check(singleton),
  registrations_paused boolean not null default false,
  database_limit_bytes bigint not null default 500000000 check(database_limit_bytes>0)
);
insert into public.app_limits default values;

create table public.accounts (
  id uuid primary key,
  owner_id uuid not null references public.profiles(id),
  version integer not null check (version > 0),
  data jsonb not null,
  normalized_address text generated always as (lower(data->>'address')) stored,
  total_value_usd numeric generated always as ((data->>'totalValueUsd')::numeric) stored,
  unique(owner_id,id),
  unique(owner_id,normalized_address),
  check (data->>'id' = id::text and data->>'ownerId' = owner_id::text),
  check ((data->>'version')::integer = version),
  check (length(data->>'name') between 1 and 200),
  check (data->>'kind' in ('bank','broker','exchange','evm','other')),
  check (data->>'valuationMode' in ('detailed','account_total')),
  check (data->>'source' in ('manual','debank')),
  check ((data->>'kind' = 'evm') = (normalized_address is not null)),
  check (normalized_address is null or normalized_address ~ '^0x[0-9a-f]{40}$'),
  check (public.valid_decimal(data->'totalValueUsd',true)),
  check (jsonb_typeof(data->'archived') = 'boolean')
);

create table public.instruments (
  id text primary key,
  data jsonb not null,
  quote_unit_factor numeric generated always as ((data->>'quoteUnitFactor')::numeric) stored,
  check(data->>'id' = id),
  check(data->>'assetType' in ('crypto','equity','fund','cash','other')),
  check(public.valid_decimal(data->'quoteUnitFactor') and quote_unit_factor > 0),
  check(not data ? 'ownerId' and not data ? 'note'),
  check(data->>'contractAddress' is null or
    ((data->>'contractAddress') ~ '^0x[0-9a-fA-F]{40}$' and data->>'chainId' is not null and not (data->>'native')::boolean))
);

create table public.positions (
  id uuid primary key,
  owner_id uuid not null references public.profiles(id),
  account_id uuid not null,
  version integer not null check(version > 0),
  data jsonb not null,
  quantity numeric generated always as ((data->>'quantity')::numeric) stored,
  manual_unit_price numeric generated always as ((data->>'manualUnitPrice')::numeric) stored,
  manual_total_value numeric generated always as ((data->>'manualTotalValue')::numeric) stored,
  unique(owner_id,id),
  foreign key(owner_id,account_id) references public.accounts(owner_id,id),
  check(data->>'id' = id::text and data->>'ownerId' = owner_id::text and data->>'accountId' = account_id::text),
  check((data->>'version')::integer = version),
  check(length(data->>'name') between 1 and 200),
  check(data->>'assetType' in ('crypto','equity','fund','cash','other')),
  check(data->>'kind' in ('standard','bank_deposit','defi')),
  check(data->>'direction' in ('asset','liability')),
  check(data->>'valuationMode' in ('market','fx','manual_price','manual_total')),
  check(data->>'currency' ~ '^[A-Z]{3}$'),
  check(public.valid_decimal(data->'quantity') and public.valid_decimal(data->'manualUnitPrice') and public.valid_decimal(data->'manualTotalValue',data->>'kind'='defi' and data->>'direction'='asset')),
  check(case data->>'valuationMode'
    when 'manual_price' then quantity is not null and manual_unit_price is not null and manual_total_value is null
    when 'manual_total' then manual_total_value is not null and manual_unit_price is null
    else quantity is not null and manual_unit_price is null and manual_total_value is null end),
  check((data->>'assetType' <> 'cash' and data->>'kind' <> 'bank_deposit') or data->>'valuationMode' = 'fx'),
  check(data->>'kind' <> 'bank_deposit' or data->>'assetType' = 'cash'),
  check(data->>'source' in ('manual','debank')),
  check(jsonb_typeof(data->'closed') = 'boolean')
);
create index positions_owner_account on public.positions(owner_id,account_id);

create table public.quotes (
  id text primary key,
  data jsonb not null,
  price numeric generated always as ((data->>'price')::numeric) stored,
  check(data->>'id' = id),
  check(data->>'kind' in ('realtime','delayed','close','fx')),
  check(data->>'currency' ~ '^[A-Z]{3}$'),
  check(public.valid_decimal(data->'price') and price >= 0 and price is not null),
  check(not data ? 'ownerId' and not data ? 'note')
);

create table public.observations (
  id uuid primary key,
  owner_id uuid not null references public.profiles(id),
  account_id uuid not null,
  position_id uuid,
  observed_at timestamptz not null,
  data jsonb not null,
  total_value_usd numeric generated always as ((data->>'totalValueUsd')::numeric) stored,
  rounding_error_usd numeric generated always as ((data->>'roundingErrorUsd')::numeric) stored,
  unique(owner_id,id),
  foreign key(owner_id,account_id) references public.accounts(owner_id,id),
  foreign key(owner_id,position_id) references public.positions(owner_id,id),
  check(data->>'id' = id::text and data->>'ownerId' = owner_id::text),
  check(public.valid_decimal(data->'totalValueUsd',true) and public.valid_decimal(data->'roundingErrorUsd'))
);
create index observations_owner_time on public.observations(owner_id,observed_at);

create table public.snapshots (
  id uuid primary key,
  owner_id uuid not null references public.profiles(id),
  timestamp timestamptz not null,
  idempotency_key text not null,
  data jsonb not null,
  value_usd numeric generated always as ((data->>'valueUsd')::numeric) stored,
  unique(owner_id,id),
  unique(owner_id,idempotency_key),
  check(data->>'id' = id::text and data->>'ownerId' = owner_id::text),
  check(public.valid_decimal(data->'valueUsd',true) and value_usd is not null),
  check(public.valid_decimal(data->'assetsUsd') and public.valid_decimal(data->'liabilitiesUsd')),
  check(data->>'quality' in ('complete','mixed','partial')),
  check(data->>'reason' in ('manual','refresh','daily','archive','import','mode_change'))
);
create index snapshots_owner_timestamp on public.snapshots(owner_id,timestamp);
create unique index snapshots_one_daily on public.snapshots(owner_id,((timestamp at time zone 'UTC')::date)) where data->>'reason'='daily';

create table public.snapshot_items (
  owner_id uuid not null,
  snapshot_id uuid not null,
  item_key text not null,
  data jsonb not null,
  value_usd numeric generated always as ((data->>'valueUsd')::numeric) stored,
  quantity numeric generated always as ((data->>'quantity')::numeric) stored,
  unit_price numeric generated always as ((data->>'unitPrice')::numeric) stored,
  fx_rate numeric generated always as ((data->>'fxRate')::numeric) stored,
  rounding_error_usd numeric generated always as ((data->>'roundingErrorUsd')::numeric) stored,
  primary key(snapshot_id,item_key),
  foreign key(owner_id,snapshot_id) references public.snapshots(owner_id,id),
  check(public.valid_decimal(data->'valueUsd',true) and public.valid_decimal(data->'quantity') and public.valid_decimal(data->'unitPrice') and public.valid_decimal(data->'fxRate') and public.valid_decimal(data->'roundingErrorUsd'))
);
create index snapshot_items_owner on public.snapshot_items(owner_id,snapshot_id);

create table public.portfolio_operations (
  owner_id uuid not null references public.profiles(id),
  idempotency_key text not null,
  action text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(owner_id,idempotency_key)
);

create table public.refresh_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id),
  trigger text not null check(trigger in ('manual','cron','daily','open')),
  status text not null default 'running' check(status in ('running','success','partial','error','deferred','expired')),
  lease_token uuid not null default gen_random_uuid(),
  lease_until timestamptz not null default now() + interval '90 seconds',
  cursor integer not null default 0 check(cursor >= 0),
  errors jsonb not null default '[]',
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index refresh_runs_owner_started on public.refresh_runs(owner_id,started_at desc);
create unique index refresh_runs_one_active on public.refresh_runs(owner_id) where status = 'running';

create table public.browser_budget (
  day date primary key,
  charged_seconds numeric not null default 0,
  manual_seconds numeric not null default 0,
  check(charged_seconds >= 0 and manual_seconds >= 0)
);
create table public.browser_executor (
  singleton boolean primary key default true check(singleton),
  lease_until timestamptz,
  attempt_id uuid,
  next_allowed_at timestamptz
);
insert into public.browser_executor default values;
create table public.browser_attempts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  run_id uuid not null references public.refresh_runs(id),
  account_id uuid not null,
  account_version integer not null,
  day date not null references public.browser_budget(day),
  manual boolean not null,
  retry_of uuid unique references public.browser_attempts(id),
  outcome text not null default 'running' check(outcome in ('running','success','temporary_error','error','unknown')),
  charged_seconds numeric not null default 45,
  measured_seconds numeric,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  next_available_at timestamptz,
  error text,
  foreign key(owner_id,account_id) references public.accounts(owner_id,id)
);
create index browser_attempts_owner_account on public.browser_attempts(owner_id,account_id,started_at desc);
create table public.source_refresh_slots (
  source text primary key check(source in ('fx','crypto','equity')),
  next_allowed_at timestamptz not null
);

create function public.is_active_owner(p_owner_id uuid) returns boolean
language sql stable security definer set search_path = public,pg_temp as $$
  select p_owner_id = auth.uid() and exists(select 1 from profiles where id = p_owner_id and activated)
$$;
create function public.require_service() returns void
language plpgsql stable set search_path = public,pg_temp as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'FORBIDDEN'; end if;
end $$;
create function public.storage_pressure() returns boolean
language sql stable security definer set search_path = public,pg_temp as $$
  select pg_database_size(current_database()) >= database_limit_bytes * 0.95 from app_limits
$$;
create function public.authorize_owner(p_owner_id uuid) returns void
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  if auth.role() is distinct from 'service_role' and p_owner_id is distinct from auth.uid() then raise exception 'FORBIDDEN'; end if;
  if not exists(select 1 from profiles where id=p_owner_id and activated) then raise exception 'PROFILE_INACTIVE'; end if;
end $$;

alter table public.profiles enable row level security;
create policy own_profile on public.profiles for select to authenticated using(id=auth.uid());
do $$ declare t text; begin
  foreach t in array array['accounts','positions','observations','snapshots','snapshot_items','portfolio_operations','refresh_runs','browser_attempts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy owner_read on public.%I for select to authenticated using(public.is_active_owner(owner_id))',t);
  end loop;
  foreach t in array array['instruments','quotes'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy active_read on public.%I for select to authenticated using(public.is_active_owner(auth.uid()))',t);
  end loop;
  foreach t in array array['invitations','app_limits','browser_budget','browser_executor','source_refresh_slots'] loop
    execute format('alter table public.%I enable row level security',t);
  end loop;
end $$;

create function public.get_profile(p_owner_id uuid default auth.uid()) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  if auth.role() is distinct from 'service_role' and p_owner_id is distinct from auth.uid() then raise exception 'FORBIDDEN'; end if;
  select jsonb_build_object('activated',activated,'isOperator',is_operator) into result from profiles where id=p_owner_id;
  return coalesce(result,'{"activated":false,"isOperator":false}'::jsonb);
end $$;

create function public.bootstrap_operator(p_owner_id uuid) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  perform require_service();
  perform 1 from app_limits for update;
  if exists(select 1 from profiles where is_operator) then raise exception 'OPERATOR_ALREADY_EXISTS'; end if;
  if not exists(select 1 from profiles where id=p_owner_id and activated) and (select count(*) from profiles where activated)>=10 then raise exception 'USER_LIMIT_REACHED'; end if;
  insert into profiles(id,activated,is_operator) values(p_owner_id,true,true)
    on conflict(id) do update set activated=true,is_operator=true;
  return get_profile(p_owner_id);
end $$;

create function public.issue_invitation(p_owner_id uuid,p_token_hash text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare invitation invitations;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  if not exists(select 1 from profiles where id=p_owner_id and is_operator) then raise exception 'FORBIDDEN'; end if;
  insert into invitations(token_hash,issued_by) values(p_token_hash,p_owner_id) returning * into invitation;
  return jsonb_build_object('id',invitation.id,'expiresAt',invitation.expires_at);
end $$;

create function public.redeem_invitation(p_owner_id uuid,p_token_hash text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare invitation invitations;
begin
  perform require_service();
  perform 1 from app_limits for update;
  select * into invitation from invitations where token_hash=p_token_hash and used_at is null and expires_at>now() for update;
  if not found then raise exception 'INVITATION_INVALID'; end if;
  if exists(select 1 from profiles where id=p_owner_id and activated) then raise exception 'PROFILE_ALREADY_ACTIVE'; end if;
  if exists(select 1 from app_limits where registrations_paused) or storage_pressure() then raise exception 'REGISTRATIONS_PAUSED'; end if;
  if (select count(*) from profiles where activated)>=10 then raise exception 'USER_LIMIT_REACHED'; end if;
  insert into profiles(id,activated) values(p_owner_id,true) on conflict(id) do update set activated=true;
  update invitations set used_by=p_owner_id,used_at=now() where id=invitation.id;
  return get_profile(p_owner_id);
end $$;

create function public.get_portfolio(p_owner_id uuid default auth.uid(),p_history_from timestamptz default now()-interval '365 days',p_history_to timestamptz default now(),p_history_details boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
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

create function public.insert_snapshot(p_owner_id uuid,p_snapshot jsonb,p_key text) returns uuid
language plpgsql set search_path = public,pg_temp as $$
declare new_id uuid := (p_snapshot->>'id')::uuid; item jsonb;
begin
  if p_snapshot->>'ownerId' is distinct from p_owner_id::text then raise exception 'OWNER_MISMATCH'; end if;
  insert into snapshots(id,owner_id,timestamp,idempotency_key,data)
    values(new_id,p_owner_id,(p_snapshot->>'timestamp')::timestamptz,p_key,(p_snapshot-'items') || jsonb_build_object('idempotencyKey',p_key));
  for item in select value from jsonb_array_elements(case when (p_snapshot->>'detailed')::boolean then coalesce(p_snapshot->'items','[]') else '[]'::jsonb end) loop
    if not exists(select 1 from accounts where owner_id=p_owner_id and id=(item->>'accountId')::uuid) then raise exception 'SNAPSHOT_ACCOUNT_MISMATCH'; end if;
    insert into snapshot_items(owner_id,snapshot_id,item_key,data) values(p_owner_id,new_id,item->>'key',item);
  end loop;
  if p_snapshot->>'reason'='daily' then update profiles set last_daily_at=greatest(last_daily_at,(p_snapshot->>'timestamp')::timestamptz) where id=p_owner_id; end if;
  update profiles set settings=jsonb_set(settings,'{observationStartedAt}',to_jsonb((p_snapshot->>'timestamp')::text))
    where id=p_owner_id and (settings->>'observationStartedAt' is null or (p_snapshot->>'timestamp')::timestamptz<(settings->>'observationStartedAt')::timestamptz);
  return new_id;
end $$;

create function public.commit_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_state jsonb,p_snapshot jsonb,p_action text,p_observations jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare current_version bigint; result jsonb; row_data jsonb; existing jsonb; new_snapshot_id uuid; changed boolean := false;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select version into current_version from profiles where id=p_owner_id for update;
  select o.result into result from portfolio_operations o where owner_id=p_owner_id and idempotency_key=p_idempotency_key;
  if found then
    if exists(select 1 from portfolio_operations where owner_id=p_owner_id and idempotency_key=p_idempotency_key and action<>p_action) then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return result || '{"replayed":true}'::jsonb;
  end if;
  if current_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  if length(p_idempotency_key) not between 1 and 200 then raise exception 'INVALID_IDEMPOTENCY_KEY'; end if;
  if jsonb_typeof(p_state->'accounts') is distinct from 'array' or jsonb_typeof(p_state->'positions') is distinct from 'array' then raise exception 'INVALID_STATE'; end if;
  if exists(select 1 from accounts a where a.owner_id=p_owner_id and not exists(select 1 from jsonb_array_elements(p_state->'accounts') j where j->>'id'=a.id::text)) or
     exists(select 1 from positions p where p.owner_id=p_owner_id and not exists(select 1 from jsonb_array_elements(p_state->'positions') j where j->>'id'=p.id::text)) then raise exception 'DELETION_NOT_SUPPORTED'; end if;
  if (select count(*) from jsonb_array_elements(p_state->'accounts') j where j->>'kind'='evm')>10 then raise exception 'ADDRESS_LIMIT_REACHED'; end if;
  if (select count(*) from jsonb_array_elements(p_state->'positions') j where j->>'source'='manual' and not coalesce((j->>'closed')::boolean,false))>200 then raise exception 'POSITION_LIMIT_REACHED'; end if;
  for row_data in select value from jsonb_array_elements(p_state->'accounts') loop
    if row_data->>'ownerId' is distinct from p_owner_id::text then raise exception 'OWNER_MISMATCH'; end if;
    select data into existing from accounts where id=(row_data->>'id')::uuid and owner_id=p_owner_id;
    if found then
      if row_data=existing then continue; end if;
      if (row_data->>'version')::integer is distinct from (existing->>'version')::integer+1 then raise exception 'VERSION_CONFLICT'; end if;
      update accounts set version=(row_data->>'version')::integer,data=row_data where owner_id=p_owner_id and id=(row_data->>'id')::uuid;
    else
      if (row_data->>'version')::integer is distinct from 1 then raise exception 'VERSION_CONFLICT'; end if;
      insert into accounts(id,owner_id,version,data) values((row_data->>'id')::uuid,p_owner_id,1,row_data);
    end if;
    changed:=true;
  end loop;
  for row_data in select value from jsonb_array_elements(p_state->'positions') loop
    if row_data->>'ownerId' is distinct from p_owner_id::text then raise exception 'OWNER_MISMATCH'; end if;
    select data into existing from positions where id=(row_data->>'id')::uuid and owner_id=p_owner_id;
    if found then
      if row_data=existing then continue; end if;
      if (row_data->>'version')::integer is distinct from (existing->>'version')::integer+1 then raise exception 'VERSION_CONFLICT'; end if;
      update positions set account_id=(row_data->>'accountId')::uuid,version=(row_data->>'version')::integer,data=row_data where owner_id=p_owner_id and id=(row_data->>'id')::uuid;
    else
      if (row_data->>'version')::integer is distinct from 1 then raise exception 'VERSION_CONFLICT'; end if;
      insert into positions(id,owner_id,account_id,version,data) values((row_data->>'id')::uuid,p_owner_id,(row_data->>'accountId')::uuid,1,row_data);
    end if;
    changed:=true;
  end loop;
  for row_data in select value from jsonb_array_elements(p_observations) loop
    if row_data->>'ownerId' is distinct from p_owner_id::text then raise exception 'OWNER_MISMATCH'; end if;
    select data into existing from observations where id=(row_data->>'id')::uuid;
    if found then
      if row_data is distinct from existing then raise exception 'IMMUTABLE_OBSERVATION'; end if;
      continue;
    end if;
    insert into observations(id,owner_id,account_id,position_id,observed_at,data) values((row_data->>'id')::uuid,p_owner_id,(row_data->>'accountId')::uuid,(row_data->>'positionId')::uuid,(row_data->>'observedAt')::timestamptz,row_data);
    changed:=true;
  end loop;
  if p_state ? 'settings' then
    if not exists(select 1 from pg_timezone_names where name=p_state->'settings'->>'timezone') then raise exception 'INVALID_TIMEZONE'; end if;
    update profiles set settings=jsonb_build_object('timezone',p_state->'settings'->>'timezone','observationStartedAt',settings->'observationStartedAt') where id=p_owner_id;
  end if;
  if changed and (p_snapshot is null or p_snapshot='null'::jsonb) then raise exception 'SNAPSHOT_REQUIRED'; end if;
  if p_snapshot is not null and p_snapshot<>'null'::jsonb then
    if p_snapshot->>'reason'='refresh' and (storage_pressure() or exists(select 1 from snapshots where owner_id=p_owner_id and data->>'reason'='refresh' and timestamp>now()-interval '1 hour')) then
      null;
    else
      new_snapshot_id:=insert_snapshot(p_owner_id,p_snapshot,p_idempotency_key);
    end if;
  end if;
  update profiles set version=version+1 where id=p_owner_id returning version into current_version;
  result:=jsonb_build_object('version',current_version,'snapshotId',new_snapshot_id,'replayed',false);
  insert into portfolio_operations(owner_id,idempotency_key,action,result) values(p_owner_id,p_idempotency_key,p_action,result);
  return result;
end $$;

create function public.restore_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare result jsonb; point jsonb; row_data jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  perform 1 from profiles where id=p_owner_id for update;
  select o.result into result from portfolio_operations o where owner_id=p_owner_id and idempotency_key=p_idempotency_key;
  if found then
    if exists(select 1 from portfolio_operations where owner_id=p_owner_id and idempotency_key=p_idempotency_key and action<>'import_json') then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return result || '{"replayed":true}'::jsonb;
  end if;
  if exists(select 1 from accounts where owner_id=p_owner_id) or exists(select 1 from positions where owner_id=p_owner_id) or exists(select 1 from snapshots where owner_id=p_owner_id) then raise exception 'PORTFOLIO_NOT_EMPTY'; end if;
  -- Restored quotes remain embedded in historical items and never enter shared quotes.
  point:=p_data->'snapshots'->0;
  if point is null then raise exception 'IMPORT_SNAPSHOT_REQUIRED'; end if;
  result:=commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_data,point,'import_json',coalesce(p_data->'observations','[]'));
  update profiles set restored_instruments=coalesce(p_data->'instruments','[]') where id=p_owner_id;
  for point in select value from jsonb_array_elements(p_data->'snapshots') with ordinality j(value,n) where n>1 loop
    perform insert_snapshot(p_owner_id,point,'import:' || p_idempotency_key || ':' || (point->>'id'));
  end loop;
  return result;
end $$;

create function public.get_operation_result(p_owner_id uuid,p_idempotency_key text) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select o.result || jsonb_build_object('action',o.action) into result from portfolio_operations o where owner_id=p_owner_id and idempotency_key=p_idempotency_key;
  return result;
end $$;

create function public.get_refresh_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select jsonb_build_object('runId',id,'status',case when status='running' and lease_until<=now() then 'expired' else status end,
    'cursor',cursor,'errors',errors,'startedAt',started_at,'finishedAt',finished_at,
    'nextAvailableAt',case when status='running' then lease_until else started_at+interval '1 minute' end)
  into result from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  return result;
end $$;

create function public.get_operator_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare bytes bigint; maximum_bytes bigint; budget browser_budget; today date:=(now() at time zone 'UTC')::date;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  if not exists(select 1 from profiles where id=p_owner_id and is_operator) then raise exception 'FORBIDDEN'; end if;
  bytes:=pg_database_size(current_database());
  select database_limit_bytes into maximum_bytes from app_limits;
  select * into budget from browser_budget where day=today;
  return jsonb_build_object('databaseBytes',bytes,'databaseLimitBytes',maximum_bytes,'databaseUsagePercent',round(bytes::numeric/maximum_bytes*100,2),
    'registrationsPaused',(select registrations_paused from app_limits) or storage_pressure(),'activeUsers',(select count(*) from profiles where activated),'maxUsers',10,
    'browser',jsonb_build_object('day',today,'chargedSeconds',coalesce(budget.charged_seconds,0),'manualSeconds',coalesce(budget.manual_seconds,0),'dailyLimitSeconds',420,'manualLimitSeconds',105));
end $$;

create function public.store_quotes(p_quotes jsonb,p_instruments jsonb default '[]') returns void
language plpgsql security definer set search_path = public,pg_temp as $$
declare row_data jsonb;
begin
  perform require_service();
  for row_data in select value from jsonb_array_elements(p_instruments) loop
    insert into instruments(id,data) values(row_data->>'id',row_data) on conflict(id) do nothing;
  end loop;
  for row_data in select value from jsonb_array_elements(p_quotes) loop
    insert into quotes(id,data) values(row_data->>'id',row_data) on conflict(id) do update set data=excluded.data
    where (excluded.data->>'observedAt')::timestamptz >= (quotes.data->>'observedAt')::timestamptz;
  end loop;
end $$;

create function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; duration interval;
begin
  perform require_service();
  duration:=case p_source when 'fx' then interval '6 hours' when 'crypto' then interval '1 hour' when 'equity' then interval '24 hours' end;
  if duration is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at) values(p_source,now()+duration)
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at where source_refresh_slots.next_allowed_at<=now() returning source into claimed;
  return claimed is not null;
end $$;

create function public.acquire_refresh(p_owner_id uuid,p_trigger text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare run refresh_runs; portfolio_version bigint; prior_cursor integer;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select version into portfolio_version from profiles where id=p_owner_id for update;
  update refresh_runs set status='expired',finished_at=now() where owner_id=p_owner_id and status='running' and lease_until<=now();
  select * into run from refresh_runs where owner_id=p_owner_id and status='running';
  if found then return jsonb_build_object('status','running','runId',run.id,'nextAvailableAt',run.lease_until); end if;
  select * into run from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  if found and run.started_at>now()-interval '1 minute' then return jsonb_build_object('status','deferred','runId',run.id,'nextAvailableAt',run.started_at+interval '1 minute'); end if;
  prior_cursor:=coalesce(run.cursor,0);
  insert into refresh_runs(owner_id,trigger,cursor) values(p_owner_id,p_trigger,prior_cursor) returning * into run;
  return jsonb_build_object('status','acquired','runId',run.id,'leaseToken',run.lease_token,'version',portfolio_version,'cursor',run.cursor,'nextAvailableAt',run.lease_until);
end $$;

create function public.reserve_browser_attempt(p_run_id uuid,p_lease_token uuid,p_account_id uuid,p_retry_of uuid default null) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare run refresh_runs; account accounts; executor browser_executor; budget browser_budget; previous browser_attempts; attempt browser_attempts; is_manual boolean; next_at timestamptz; today date:=(now() at time zone 'UTC')::date;
begin
  perform require_service();
  select * into run from refresh_runs where id=p_run_id and lease_token=p_lease_token and status='running' and lease_until>now() for update;
  if not found then raise exception 'LEASE_LOST'; end if;
  perform authorize_owner(run.owner_id);
  if exists(select 1 from browser_attempts where run_id=p_run_id) then raise exception 'ONE_BROWSER_ATTEMPT_PER_RUN'; end if;
  select * into account from accounts where id=p_account_id and owner_id=run.owner_id for update;
  if not found or account.data->>'kind'<>'evm' or (account.data->>'archived')::boolean or account.data->>'source'<>'debank' then raise exception 'ACCOUNT_NOT_AUTOMATIC'; end if;
  is_manual:=run.trigger in ('manual','open');
  select * into previous from browser_attempts where owner_id=run.owner_id and account_id=p_account_id order by started_at desc limit 1;
  if p_retry_of is not null then
    if previous.id is distinct from p_retry_of or previous.outcome<>'temporary_error' or previous.retry_of is not null or exists(select 1 from browser_attempts where retry_of=p_retry_of) then raise exception 'RETRY_NOT_ALLOWED'; end if;
    next_at:=coalesce(previous.next_available_at,previous.started_at+interval '10 seconds');
  elsif previous.id is not null then
    next_at:=greatest(previous.next_available_at,previous.started_at + case when is_manual then interval '6 hours' else interval '24 hours' end);
  end if;
  if next_at>now() then return jsonb_build_object('status','deferred','reason','frequency','nextAvailableAt',next_at); end if;
  select * into executor from browser_executor for update;
  if greatest(executor.lease_until,executor.next_allowed_at)>now() then return jsonb_build_object('status','deferred','reason','executor_busy','nextAvailableAt',greatest(executor.lease_until,executor.next_allowed_at)); end if;
  insert into browser_budget(day) values(today) on conflict do nothing;
  select * into budget from browser_budget where day=today for update;
  if budget.charged_seconds+45>420 or (is_manual and budget.manual_seconds+45>105) then
    return jsonb_build_object('status','deferred','reason','daily_budget','nextAvailableAt',(today+1)::timestamp at time zone 'UTC');
  end if;
  insert into browser_attempts(owner_id,run_id,account_id,account_version,day,manual,retry_of) values(run.owner_id,run.id,p_account_id,account.version,today,is_manual,p_retry_of) returning * into attempt;
  update browser_budget set charged_seconds=charged_seconds+45,manual_seconds=manual_seconds+case when is_manual then 45 else 0 end where day=today;
  update browser_executor set attempt_id=attempt.id,lease_until=now()+interval '90 seconds',next_allowed_at=now()+interval '10 seconds';
  return jsonb_build_object('status','acquired','attemptId',attempt.id,'accountVersion',account.version,'remainingSeconds',420-budget.charged_seconds-45);
end $$;

create function public.finish_browser_attempt(p_attempt_id uuid,p_run_id uuid,p_lease_token uuid,p_measured_seconds numeric default null,p_outcome text default 'success',p_error text default null,p_retry_after timestamptz default null) returns void
language plpgsql security definer set search_path = public,pg_temp as $$
declare attempt browser_attempts; charged numeric;
begin
  perform require_service();
  perform 1 from refresh_runs where id=p_run_id and lease_token=p_lease_token and status='running' and lease_until>now() for update;
  if not found then raise exception 'LEASE_LOST'; end if;
  perform 1 from browser_executor for update;
  select * into attempt from browser_attempts where id=p_attempt_id and run_id=p_run_id for update;
  if not found then raise exception 'ATTEMPT_NOT_FOUND'; end if;
  if attempt.finished_at is not null then return; end if;
  if p_outcome not in ('success','temporary_error','error','unknown') or p_measured_seconds<0 then raise exception 'INVALID_ATTEMPT_RESULT'; end if;
  charged:=coalesce(p_measured_seconds,45);
  update browser_budget set charged_seconds=charged_seconds+charged-attempt.charged_seconds,manual_seconds=manual_seconds+case when attempt.manual then charged-attempt.charged_seconds else 0 end where day=attempt.day;
  update browser_attempts set charged_seconds=charged,measured_seconds=p_measured_seconds,outcome=p_outcome,error=left(p_error,500),next_available_at=p_retry_after,finished_at=now() where id=p_attempt_id;
  -- An unknown remote outcome retains the execution lease and worst-case charge.
  if p_outcome<>'unknown' then update browser_executor set lease_until=now() where attempt_id=p_attempt_id; end if;
end $$;

create function public.finish_refresh(p_run_id uuid,p_lease_token uuid,p_status text,p_errors jsonb default '[]',p_cursor integer default 0) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare run refresh_runs;
begin
  perform require_service();
  if p_status not in ('success','partial','error','deferred') then raise exception 'INVALID_RUN_STATUS'; end if;
  select * into run from refresh_runs where id=p_run_id and lease_token=p_lease_token;
  if not found then raise exception 'LEASE_LOST'; end if;
  perform 1 from profiles where id=run.owner_id for update;
  update refresh_runs set status=p_status,errors=p_errors,cursor=p_cursor,finished_at=now()
    where id=p_run_id and lease_token=p_lease_token and status='running' and lease_until>now() returning * into run;
  if not found then raise exception 'LEASE_LOST'; end if;
  update profiles set last_refresh_at=now() where id=run.owner_id;
  return jsonb_build_object('id',run.id,'status',run.status,'cursor',run.cursor,'errors',run.errors,'finishedAt',run.finished_at);
end $$;

create function public.due_users(p_limit integer default 1) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  perform require_service();
  with candidates as (
    select id from profiles p where activated and not exists(select 1 from refresh_runs r where r.owner_id=p.id and r.status='running' and r.lease_until>now())
      and (last_dispatch_at is null or last_dispatch_at<now()-interval '5 minutes')
    order by last_dispatch_at nulls first,id limit least(greatest(p_limit,1),10) for update skip locked
  ), selected as (
    update profiles p set last_dispatch_at=now() from candidates c where p.id=c.id returning p.id,p.last_daily_at
  ) select coalesce(jsonb_agg(jsonb_build_object('ownerId',id,'dailyDue',(now() at time zone 'UTC')::time>='00:10'::time and (last_daily_at is null or (last_daily_at at time zone 'UTC')::date<(now() at time zone 'UTC')::date))),'[]') into result from selected;
  return result;
end $$;

do $$ declare object_name text; signature regprocedure; begin
  foreach object_name in array array['profiles','invitations','app_limits','accounts','instruments','positions','quotes','observations','snapshots','snapshot_items','portfolio_operations','refresh_runs','browser_budget','browser_executor','browser_attempts','source_refresh_slots'] loop
    execute format('revoke all on table public.%I from public,anon,authenticated',object_name);
    execute format('grant all on table public.%I to service_role',object_name);
  end loop;
  for signature in
    select unnest(array[
      'public.valid_decimal(jsonb,boolean)','public.is_active_owner(uuid)','public.require_service()',
      'public.storage_pressure()','public.authorize_owner(uuid)','public.get_profile(uuid)',
      'public.bootstrap_operator(uuid)','public.issue_invitation(uuid,text)','public.redeem_invitation(uuid,text)',
      'public.get_portfolio(uuid,timestamptz,timestamptz,boolean)','public.insert_snapshot(uuid,jsonb,text)',
      'public.commit_portfolio(uuid,bigint,text,jsonb,jsonb,text,jsonb)','public.restore_portfolio(uuid,bigint,text,jsonb)',
      'public.get_operation_result(uuid,text)','public.get_refresh_status(uuid)','public.get_operator_status(uuid)',
      'public.store_quotes(jsonb,jsonb)','public.claim_quote_refresh(text)','public.acquire_refresh(uuid,text)',
      'public.reserve_browser_attempt(uuid,uuid,uuid,uuid)','public.finish_browser_attempt(uuid,uuid,uuid,numeric,text,text,timestamptz)',
      'public.finish_refresh(uuid,uuid,text,jsonb,integer)','public.due_users(integer)'
    ])::regprocedure
  loop
    execute format('revoke all on function %s from public,anon,authenticated',signature);
    execute format('grant execute on function %s to service_role',signature);
  end loop;
end $$;
grant select on public.profiles,public.accounts,public.positions,public.instruments,public.quotes,public.observations,public.snapshots,public.snapshot_items,public.refresh_runs,public.browser_attempts to authenticated;
grant execute on function public.is_active_owner(uuid),public.get_profile(uuid),public.get_portfolio(uuid,timestamptz,timestamptz,boolean) to authenticated;
grant usage on schema public to authenticated,service_role;

commit;
