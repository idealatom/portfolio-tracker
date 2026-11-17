begin;

-- Bitcoin keys are stored in canonical xpub encoding. Their case matters.
alter table public.accounts
  drop constraint accounts_data_check1,
  drop constraint accounts_data_check3,
  add constraint accounts_kind_check check (data->>'kind' in ('bank','broker','exchange','evm','bitcoin','other')),
  add constraint accounts_source_check check (data->>'source' in ('manual','debank','bitcoin')),
  add constraint accounts_bitcoin_check check (case when data->>'kind' = 'bitcoin' then
    data->>'source' = 'bitcoin' and data->>'valuationMode' = 'detailed'
    and coalesce(data->>'bitcoinXpub', '') ~ '^xpub[1-9A-HJ-NP-Za-km-z]{107}$'
    and coalesce(data->>'bitcoinScanMode', '') in ('auto','legacy','nested-segwit','native-segwit')
  else data->>'source' <> 'bitcoin' and not (data ?| array['bitcoinXpub','bitcoinScanMode']) end);
create unique index accounts_owner_bitcoin_xpub on public.accounts(owner_id, (data->>'bitcoinXpub'))
  where data->>'kind' = 'bitcoin';

alter table public.positions
  drop constraint positions_data_check9,
  add constraint positions_source_check check (data->>'source' in ('manual','debank','bitcoin'));

-- Scheduled scans share the wallet cursor and wait an hour before retrying transient failures.
alter table public.source_refresh_slots
  drop constraint source_refresh_slots_source_check,
  add constraint source_refresh_slots_source_check check (
    source in ('fx','crypto','equity') or source ~ '^(crypto|bitcoin):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

create or replace function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; next_at timestamptz;
begin
  perform require_service();
  next_at:=case when p_source in ('fx','crypto') or p_source ~ '^crypto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' + interval '1 hour'
    when p_source='equity' then now()+interval '24 hours'
    when p_source ~ '^bitcoin:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then now()+interval '1 hour' end;
  if next_at is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at) values(p_source,next_at)
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at where source_refresh_slots.next_allowed_at<=now() returning source into claimed;
  return claimed is not null;
end $$;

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

  -- Quote-only and app-open refreshes must not erase a wallet's unresolved result.
  select coalesce(jsonb_agg(latest.issue order by latest.started_at desc),'[]') into account_errors
  from (
    select distinct on (issue->>'accountId') issue,r.started_at
    from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
    where r.owner_id=p_owner_id and issue->>'accountId' is not null
    order by issue->>'accountId',r.started_at desc,r.id desc
  ) latest
  join accounts a on a.id::text=latest.issue->>'accountId' and a.owner_id=p_owner_id
  where a.data->>'source' in ('debank','bitcoin') and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>=latest.started_at
    );
  return jsonb_set(result,'{accountErrors}',account_errors);
end $$;

commit;
