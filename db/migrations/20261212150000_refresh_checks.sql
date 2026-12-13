begin;

-- A rejected or replayed refresh cannot install a market quote without its corresponding checks.
create function public.commit_crypto_refresh(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,
  p_state jsonb,p_snapshot jsonb,p_action text,p_observations jsonb,p_quotes jsonb,p_instruments jsonb) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare result jsonb;
begin
  if p_action not in ('refresh','daily') then raise exception 'INVALID_ACTION'; end if;
  result := commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_state,p_snapshot,p_action,p_observations);
  if not (result->>'replayed')::boolean then
    perform store_quotes(p_quotes,p_instruments);
  end if;
  return result;
end $$;

-- An intervening cooldown or network failure says nothing about an earlier
-- token check. Only an unresolved DeBank-valued holding needs its flag back.
with last_mismatch as (
  select r.owner_id, issue->>'accountId' as account_id, issue->>'symbol' as symbol,
    max(coalesce(r.finished_at,r.started_at)) as checked_at
  from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
  where issue->>'code'='price_mismatch' and issue->>'accountId' is not null
  group by r.owner_id, issue->>'accountId', issue->>'symbol'
), repaired as (
  update positions p set version = p.version + 1,
    data = (case when p.data->>'valuationMode'='manual_total' then p.data || '{"priceMismatch":true}'::jsonb
      else p.data - 'priceMismatch' end) || jsonb_build_object('version',p.version + 1)
  from last_mismatch r join accounts a on a.owner_id=r.owner_id and a.id::text=r.account_id
    join schema_migrations m on m.filename='20261212140000_debank_price_checks.sql'
  where p.account_id=a.id and p.owner_id=a.owner_id and a.data @> '{"source":"debank","archived":false}'
    and p.data @> '{"source":"debank","closed":false}' and p.data->>'name'=r.symbol and r.checked_at <= m.applied_at
    and ((p.data->>'valuationMode'='manual_total' and not p.data ? 'priceMismatch')
      -- The previous migration could flag an already resolved token. A market
      -- holding could not have a real flag before that migration. Never clear
      -- one if the portfolio has been written by the new application since.
      or (p.data @> '{"valuationMode":"market","priceMismatch":true}' and not exists (
        select from portfolio_operations op where op.owner_id=p.owner_id and op.created_at>=m.applied_at
      )))
    and not exists (select from observations o where o.account_id=a.id and o.owner_id=a.owner_id
      and o.data->>'source'='debank' and o.observed_at>r.checked_at)
  returning p.owner_id
)
update profiles set version=version+1 where id in (select owner_id from repaired);

-- Keep the reference to the latest non-price issue on each account. A poll
-- then reads at most one run per account, regardless of the archive size.
alter table public.accounts add column last_sync_error_run uuid;
create index observations_account_source_time on public.observations(account_id, (data->>'source'), observed_at);

update accounts a set last_sync_error_run = latest.id
from (
  select distinct on (r.owner_id, issue->>'accountId') r.owner_id, issue->>'accountId' as account_id,r.id
  from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
  where issue->>'accountId' is not null and issue->>'code' not in ('price_mismatch','market_price_mismatch')
  order by r.owner_id, issue->>'accountId', r.started_at desc, r.id desc
) latest where a.owner_id=latest.owner_id and a.id::text=latest.account_id;

create function public.remember_sync_error() returns trigger language plpgsql set search_path = public,pg_temp as $$
begin
  update accounts a set last_sync_error_run = new.id
    where owner_id=new.owner_id
      and a.id::text in (select issue->>'accountId' from jsonb_array_elements(new.errors) issue
        where issue->>'code' not in ('price_mismatch','market_price_mismatch'))
      and not exists (select from refresh_runs r where r.id=a.last_sync_error_run
        and (r.started_at,r.id) >= (new.started_at,new.id));
  return null;
end $$;

create trigger remember_sync_error after insert or update of errors on public.refresh_runs
  for each row when (new.errors <> '[]'::jsonb) execute function public.remember_sync_error();

create or replace function public.get_refresh_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb; account_errors jsonb; price_errors jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select jsonb_build_object('runId',id,'status',case when status='running' and lease_until<=now() then 'expired' else status end,
    'cursor',cursor,'errors',errors,'startedAt',started_at,'finishedAt',finished_at,
    'nextAvailableAt',case when status='running' then lease_until else started_at+interval '1 minute' end)
  into result from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  -- A completed balance observation cannot establish that a market quote was checked.
  select coalesce(jsonb_agg(jsonb_build_object(
    'source','crypto','accountId',a.id,'symbol',p.data->>'name',
    'code',case when p.data->>'valuationMode'='market' then 'market_price_mismatch' else 'price_mismatch' end
  ) order by p.id),'[]') into price_errors
  from positions p join accounts a on p.account_id=a.id and p.owner_id=a.owner_id
  where p.owner_id=p_owner_id and p.data @> '{"source":"debank","priceMismatch":true,"closed":false}'
    and a.data @> '{"source":"debank","archived":false}';
  if result is null then
    if price_errors = '[]' then return null; end if;
    return jsonb_build_object('status','partial','accountErrors',price_errors,'errors','[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(latest.issue order by r.started_at desc),'[]') into account_errors
  from accounts a join refresh_runs r on r.id=a.last_sync_error_run and r.owner_id=a.owner_id
  cross join lateral (
    select issue from jsonb_array_elements(r.errors) issue
    where issue->>'accountId'=a.id::text and issue->>'code' not in ('price_mismatch','market_price_mismatch')
    limit 1
  ) latest
  where a.owner_id=p_owner_id and a.data->>'source' <> 'manual' and not (a.data->>'archived')::boolean
    and not exists (
      select from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>coalesce(r.finished_at,r.started_at)
    );
  return jsonb_set(result,'{accountErrors}',price_errors || account_errors);
end $$;

commit;
