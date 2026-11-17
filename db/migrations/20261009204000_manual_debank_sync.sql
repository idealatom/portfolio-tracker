create or replace function public.acquire_refresh(p_owner_id uuid,p_trigger text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare run refresh_runs; portfolio_version bigint; prior_cursor integer;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select version into portfolio_version from profiles where id=p_owner_id for update;
  update refresh_runs set status='expired',finished_at=now() where owner_id=p_owner_id and status='running' and lease_until<=now();
  select * into run from refresh_runs where owner_id=p_owner_id and status='running';
  if found then return jsonb_build_object('status','running','runId',run.id,'nextAvailableAt',run.lease_until); end if;
  select * into run from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  if found and p_trigger<>'manual' and run.started_at>now()-interval '1 minute' then return jsonb_build_object('status','deferred','runId',run.id,'nextAvailableAt',run.started_at+interval '1 minute'); end if;
  prior_cursor:=coalesce(run.cursor,0);
  insert into refresh_runs(owner_id,trigger,cursor) values(p_owner_id,p_trigger,prior_cursor) returning * into run;
  return jsonb_build_object('status','acquired','runId',run.id,'leaseToken',run.lease_token,'version',portfolio_version,'cursor',run.cursor,'nextAvailableAt',run.lease_until);
end $$;
-- Hosted PostgREST enables safeupdate; the singleton update still needs a predicate.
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
create or replace function public.get_operator_status(p_owner_id uuid) returns jsonb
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
    'browser',jsonb_build_object('day',today,'chargedSeconds',coalesce(budget.charged_seconds,0),'manualSeconds',coalesce(budget.manual_seconds,0),'dailyLimitSeconds',420));
end $$;
