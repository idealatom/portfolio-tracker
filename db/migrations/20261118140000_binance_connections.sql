begin;

alter table public.accounts
  drop constraint accounts_source_check,
  add constraint accounts_source_check check (data->>'source' in ('manual','debank','bitcoin','binance')),
  add constraint accounts_binance_check check (data->>'source' <> 'binance' or
    (data->>'kind' = 'exchange' and data->>'valuationMode' = 'detailed' and total_value_usd is null)),
  add constraint accounts_binance_uid_check check (
    not (data ? 'binanceUid') or (data->>'source' = 'binance' and coalesce(data->>'binanceUid','') ~ '^[1-9][0-9]{0,15}$')
  ),
  drop constraint accounts_sync_paused_check,
  add constraint accounts_sync_paused_check check (
    not (data ? 'syncPaused') or (data->>'source' in ('debank','binance') and jsonb_typeof(data->'syncPaused') = 'boolean')
  );

create unique index accounts_owner_binance_uid on public.accounts(owner_id,(data->>'binanceUid'))
  where data->>'source' = 'binance';

alter table public.positions
  drop constraint positions_source_check,
  add constraint positions_source_check check (data->>'source' in ('manual','debank','bitcoin','binance'));

alter table public.source_refresh_slots
  drop constraint source_refresh_slots_source_check,
  add constraint source_refresh_slots_source_check check (
    source in ('fx','crypto','equity','binance') or source ~ '^(crypto|bitcoin):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

-- Keep key material out of the JSONB rows returned by portfolio reads and portable exports.
create table public.binance_connections (
  account_id uuid primary key,
  owner_id uuid not null,
  api_key text not null,
  secret text not null,
  attempted_at timestamptz,
  foreign key (owner_id,account_id) references public.accounts(owner_id,id) on delete cascade
);
revoke all on public.binance_connections from public;

create function public.save_binance_account(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,
  p_state jsonb,p_snapshot jsonb,p_account_id uuid,p_credentials jsonb) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  result := commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_state,p_snapshot,'save_account');
  if (result->>'replayed')::boolean then return result; end if;

  insert into binance_connections(owner_id,account_id,api_key,secret)
  values(p_owner_id,p_account_id,p_credentials->>'apiKey',p_credentials->>'secret')
  on conflict(account_id) do update set api_key=excluded.api_key,secret=excluded.secret,attempted_at=null;
  return result;
end $$;

create function public.binance_retry(p_retry_after timestamptz default null) returns text
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  perform require_service();
  if p_retry_after is not null then
    insert into source_refresh_slots(source,next_allowed_at) values('binance',p_retry_after)
    on conflict(source) do update set next_allowed_at=greatest(source_refresh_slots.next_allowed_at,excluded.next_allowed_at);
  end if;
  return (select to_jsonb(next_allowed_at)#>>'{}' from source_refresh_slots
    where source='binance' and next_allowed_at>now());
end $$;

create function public.claim_binance_refresh(p_owner_id uuid,p_account_id uuid,p_manual boolean) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare connection record; retry_at timestamptz; backoff text;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  backoff := binance_retry();
  if backoff is not null then return jsonb_build_object('status','backoff','retryAfter',backoff); end if;

  select c.*,a.data->>'binanceUid' as uid into connection from binance_connections c join accounts a on a.id=c.account_id and a.owner_id=c.owner_id
  where c.account_id=p_account_id and c.owner_id=p_owner_id and a.data->>'source'='binance'
    and not (a.data->>'archived')::boolean and a.data->'syncPaused' is distinct from 'true'::jsonb for update of c;
  if not found then return '{"status":"missing"}'; end if;
  retry_at := connection.attempted_at + case when p_manual then interval '1 minute' else interval '1 hour' end;
  if retry_at>now() then return jsonb_build_object('status','cooldown','retryAfter',retry_at); end if;
  update binance_connections set attempted_at=now() where account_id=p_account_id;
  return jsonb_build_object('status','ready','uid',connection.uid,'apiKey',connection.api_key,'secret',connection.secret);
end $$;

revoke all on function public.save_binance_account(uuid,bigint,text,jsonb,jsonb,uuid,jsonb),
  public.claim_binance_refresh(uuid,uuid,boolean),public.binance_retry(timestamptz) from public;
create or replace function public.get_refresh_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb; account_errors jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select jsonb_build_object('runId',id,'status',case when status='running' and lease_until<=now() then 'expired' else status end,
    'cursor',cursor,'errors',errors,'startedAt',started_at,'finishedAt',finished_at,
    'nextAvailableAt',case when status='running' then lease_until else started_at+interval '1 minute' end)
  into result from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  if result is null then return null; end if;

  -- Quote-only and app-open refreshes must not erase an account's unresolved result.
  select coalesce(jsonb_agg(latest.issue order by latest.started_at desc),'[]') into account_errors
  from (
    select distinct on (issue->>'accountId') issue,r.started_at
    from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
    where r.owner_id=p_owner_id and issue->>'accountId' is not null
    order by issue->>'accountId',r.started_at desc,r.id desc
  ) latest
  join accounts a on a.id::text=latest.issue->>'accountId' and a.owner_id=p_owner_id
  where a.data->>'source' in ('debank','bitcoin','binance') and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>=latest.started_at
    );
  return jsonb_set(result,'{accountErrors}',account_errors);
end $$;

commit;
