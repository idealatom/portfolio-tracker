begin;

-- How numbers and money show is a preference of the instance, next to its time zone and clock format: the digit
-- grouping and decimal mark, and whether amounts carry a currency sign or code, before or after the number. Like the
-- clock format, a preference left unset keeps the app's default, so only a chosen one is stored.

-- The same commit, accepting the two new preferences.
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
    if p_state->'settings' ? 'numberFormat' and coalesce(p_state->'settings'->>'numberFormat','') not in ('comma_dot','space_comma','dot_comma','apostrophe_dot') then raise exception 'INVALID_NUMBER_FORMAT'; end if;
    if p_state->'settings' ? 'currencyFormat' and coalesce(p_state->'settings'->>'currencyFormat','') not in ('symbol_before','symbol_after','code_before','code_after') then raise exception 'INVALID_CURRENCY_FORMAT'; end if;
    update profiles set settings=settings || jsonb_build_object('timezone',p_state->'settings'->>'timezone','timeFormat',coalesce(p_state->'settings'->>'timeFormat',settings->>'timeFormat','24h'))
      || jsonb_strip_nulls(jsonb_build_object('numberFormat',p_state->'settings'->>'numberFormat','currencyFormat',p_state->'settings'->>'currencyFormat')) where id=p_owner_id;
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


commit;
