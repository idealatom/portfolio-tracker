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
  where a.data->>'source'='debank' and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'='debank' and o.observed_at>=latest.started_at
    );
  return jsonb_set(result,'{accountErrors}',account_errors);
end $$;
