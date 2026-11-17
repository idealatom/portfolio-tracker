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
  update browser_executor set attempt_id=attempt.id,lease_until=now()+interval '90 seconds',next_allowed_at=now()+interval '10 seconds' where singleton;
  return jsonb_build_object('status','acquired','attemptId',attempt.id,'accountVersion',account.version,'remainingSeconds',420-budget.charged_seconds-45);
end $$;
