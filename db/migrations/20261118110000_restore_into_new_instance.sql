begin;

-- A backup is restored into an empty portfolio. A new instance records a snapshot of its empty portfolio within its
-- first minute, so "has no snapshots" stopped being true before anyone could restore. A portfolio that holds nothing
-- and never held anything is empty: the snapshots of that emptiness are dropped in favour of the restored history.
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
  if exists(select 1 from accounts where owner_id=p_owner_id) or exists(select 1 from positions where owner_id=p_owner_id)
     or exists(select 1 from snapshots where owner_id=p_owner_id and coalesce((data->>'totalCount')::numeric,0)>0) then raise exception 'PORTFOLIO_NOT_EMPTY'; end if;
  delete from snapshot_items where owner_id=p_owner_id;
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
