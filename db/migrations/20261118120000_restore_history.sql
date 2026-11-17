begin;

-- Earlier restores removed the startup daily snapshot but left its replay key pointing at the deleted row.
delete from public.portfolio_operations o
where o.action='daily' and o.idempotency_key ~ ('^daily:' || o.owner_id::text || ':[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  and o.result->>'snapshotId' is not null
  and not exists (select 1 from public.snapshots s where s.owner_id=o.owner_id and s.id::text=o.result->>'snapshotId');

-- Discard only empty snapshots made by the scheduler or the automatic refresh on opening the app. A manual edit, even one that never held an asset,
-- or a previously imported empty snapshot is part of the owner's history.
create function public.can_restore_portfolio(p_owner_id uuid) returns boolean
language sql stable set search_path = public,pg_temp as $$
  select not exists (select 1 from accounts where owner_id=p_owner_id)
    and not exists (select 1 from positions where owner_id=p_owner_id)
    and not exists (select 1 from snapshot_items where owner_id=p_owner_id)
    and not exists (
      select 1 from snapshots s where s.owner_id=p_owner_id and not exists (
        select 1 from portfolio_operations o where o.owner_id=s.owner_id and o.idempotency_key=s.idempotency_key
          and o.result->>'snapshotId'=s.id::text and s.data->>'totalCount'='0' and s.value_usd=0
          and o.action=s.data->>'reason' and (
            (o.action='daily' and o.idempotency_key='daily:' || s.owner_id::text || ':' || to_char(s.timestamp at time zone 'UTC','YYYY-MM-DD'))
            or (o.action='refresh' and exists (select 1 from refresh_runs r where r.owner_id=s.owner_id
              and r.trigger in ('cron','open') and o.idempotency_key='refresh:' || r.id::text))
          )
      )
    );
$$;

create or replace function public.restore_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_data jsonb) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare result jsonb; point jsonb;
begin
  perform authorize_owner(p_owner_id);
  perform 1 from profiles where id=p_owner_id for update;
  select o.result into result from portfolio_operations o where owner_id=p_owner_id and idempotency_key=p_idempotency_key;
  if found then
    if exists(select 1 from portfolio_operations where owner_id=p_owner_id and idempotency_key=p_idempotency_key and action<>'import_json') then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return result || '{"replayed":true}'::jsonb;
  end if;
  if not can_restore_portfolio(p_owner_id) then raise exception 'PORTFOLIO_NOT_EMPTY'; end if;
  delete from portfolio_operations o using snapshots s
    where s.owner_id=p_owner_id and o.owner_id=s.owner_id and o.idempotency_key=s.idempotency_key
      and o.action='daily' and o.result->>'snapshotId'=s.id::text;
  delete from snapshots where owner_id=p_owner_id;
  update profiles set settings=jsonb_set(settings,'{observationStartedAt}','null'::jsonb),last_daily_at=null where id=p_owner_id;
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

commit;
