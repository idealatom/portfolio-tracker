begin;

-- Carry currently visible pre-upgrade warnings onto their open DeBank holdings.
with outstanding as (
  select p.id, issue from profiles p
    cross join lateral jsonb_array_elements(get_refresh_status(p.id)->'accountErrors') issue
  where issue->>'code' = 'price_mismatch'
), marked as (
  update positions p set version = version + 1,
    data = p.data || jsonb_build_object('priceMismatch',true,'version',version + 1)
  from outstanding o where p.owner_id=o.id and p.account_id::text=o.issue->>'accountId'
    and p.data->>'name'=o.issue->>'symbol' and p.data @> '{"source":"debank","closed":false}'
  returning p.owner_id
)
update profiles set version=version+1 where id in (select owner_id from marked);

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

  select coalesce(jsonb_agg(latest.issue order by latest.started_at desc),'[]') into account_errors
  from (
    select distinct on (issue->>'accountId') issue,r.started_at,r.finished_at
    from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
    where r.owner_id=p_owner_id and r.errors <> '[]' and issue->>'accountId' is not null
      and issue->>'code' not in ('price_mismatch','market_price_mismatch')
    order by issue->>'accountId',r.started_at desc,r.id desc
  ) latest
  join accounts a on a.id::text=latest.issue->>'accountId' and a.owner_id=p_owner_id
  where a.data->>'source' <> 'manual' and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>coalesce(latest.finished_at,latest.started_at)
    );
  return jsonb_set(result,'{accountErrors}',price_errors || account_errors);
end $$;

commit;
