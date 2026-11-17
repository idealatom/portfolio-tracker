begin;

-- Existing DeBank wallets remain enabled; manual, archived and paused wallets do not consume a slot.
alter table public.accounts add constraint accounts_sync_paused_check check (
  not (data ? 'syncPaused') or (data->>'source' = 'debank' and jsonb_typeof(data->'syncPaused') = 'boolean')
);

create or replace function public.commit_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_state jsonb,p_snapshot jsonb,p_action text,p_observations jsonb default '[]') returns jsonb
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
  if (select count(*) from jsonb_array_elements(p_state->'accounts') j where j->>'kind'='evm' and j->>'source'='debank'
      and not coalesce((j->>'archived')::boolean,false) and j->'syncPaused' is distinct from 'true'::jsonb)>10 then raise exception 'ADDRESS_LIMIT_REACHED'; end if;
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
    if p_state->'settings' ? 'timeFormat' and coalesce(p_state->'settings'->>'timeFormat','') not in ('12h','24h') then raise exception 'INVALID_TIME_FORMAT'; end if;
    update profiles set settings=settings || jsonb_build_object('timezone',p_state->'settings'->>'timezone','timeFormat',coalesce(p_state->'settings'->>'timeFormat',settings->>'timeFormat','24h')) where id=p_owner_id;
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

-- Check under the account lock before charging browser budget, including changes since the scheduler read it.
create or replace function public.reserve_browser_attempt(p_run_id uuid,p_lease_token uuid,p_account_id uuid,p_retry_of uuid default null) returns jsonb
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
  if account.data->'syncPaused' = 'true'::jsonb then return jsonb_build_object('status','deferred','reason','sync_paused'); end if;
  is_manual:=run.trigger in ('manual','open');
  select * into previous from browser_attempts where owner_id=run.owner_id and account_id=p_account_id order by started_at desc limit 1;
  if p_retry_of is not null then
    if previous.id is distinct from p_retry_of or previous.outcome<>'temporary_error' or previous.retry_of is not null or exists(select 1 from browser_attempts where retry_of=p_retry_of) then raise exception 'RETRY_NOT_ALLOWED'; end if;
    next_at:=coalesce(previous.next_available_at,previous.started_at+interval '10 seconds');
  elsif previous.id is not null then
    next_at:=greatest(previous.next_available_at,case when not is_manual then previous.started_at+interval '24 hours' end);
  end if;
  if next_at>now() then return jsonb_build_object('status','deferred','reason','frequency','nextAvailableAt',next_at); end if;
  select * into executor from browser_executor for update;
  if greatest(executor.lease_until,executor.next_allowed_at)>now() then return jsonb_build_object('status','deferred','reason','executor_busy','nextAvailableAt',greatest(executor.lease_until,executor.next_allowed_at)); end if;
  insert into browser_budget(day) values(today) on conflict do nothing;
  select * into budget from browser_budget where day=today for update;
  if budget.charged_seconds+45>420 then
    return jsonb_build_object('status','deferred','reason','daily_budget','nextAvailableAt',(today+1)::timestamp at time zone 'UTC');
  end if;
  insert into browser_attempts(owner_id,run_id,account_id,account_version,day,manual,retry_of) values(run.owner_id,run.id,p_account_id,account.version,today,is_manual,p_retry_of) returning * into attempt;
  update browser_budget set charged_seconds=charged_seconds+45,manual_seconds=manual_seconds+case when is_manual then 45 else 0 end where day=today;
  update browser_executor set attempt_id=attempt.id,lease_until=now()+interval '90 seconds',next_allowed_at=now()+interval '10 seconds' where singleton;
  return jsonb_build_object('status','acquired','attemptId',attempt.id,'accountVersion',account.version,'remainingSeconds',420-budget.charged_seconds-45);
end $$;
-- Allow deletion after an interrupted sync's lease has expired.
create or replace function public.delete_account(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_account_id uuid,p_state jsonb,p_snapshot jsonb) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare current_version bigint; result jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select version into current_version from profiles where id=p_owner_id for update;
  select o.result into result from portfolio_operations o where owner_id=p_owner_id and idempotency_key=p_idempotency_key;
  if found then
    if exists(select 1 from portfolio_operations where owner_id=p_owner_id and idempotency_key=p_idempotency_key and action<>'delete_account') then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return result || '{"replayed":true}'::jsonb;
  end if;
  if current_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  -- Serialize with a new browser reservation, which locks the same account row.
  perform 1 from accounts where owner_id=p_owner_id and id=p_account_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if exists(select 1 from jsonb_array_elements(p_state->'accounts') j where j->>'id'=p_account_id::text)
     or exists(select 1 from jsonb_array_elements(p_state->'positions') j where j->>'accountId'=p_account_id::text) then raise exception 'INVALID_STATE'; end if;
  if exists(select 1 from browser_attempts a join refresh_runs r on r.id=a.run_id
    where a.owner_id=p_owner_id and a.account_id=p_account_id and a.outcome='running'
      and r.status='running' and r.lease_until>now()) then raise exception 'ACCOUNT_SYNCING'; end if;
  delete from observations where owner_id=p_owner_id
    and (account_id=p_account_id or position_id in (select id from positions where owner_id=p_owner_id and account_id=p_account_id));
  delete from positions where owner_id=p_owner_id and account_id=p_account_id;
  delete from browser_attempts where owner_id=p_owner_id and account_id=p_account_id;
  delete from accounts where owner_id=p_owner_id and id=p_account_id;
  return commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_state,p_snapshot,'delete_account','[]');
end $$;

commit;
