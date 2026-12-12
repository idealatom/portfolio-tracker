begin;

-- Old imports could mark an empty chart complete. A live point in the hour of the
-- request is not evidence of a backfill. Reopen such series once, without dropping points.
update public.price_history_backfills b set completed_at = null
  where b.completed_at is not null and not exists (
    select 1 from public.price_history h where h.instrument_id = b.instrument_id
      and h.at < date_trunc('hour', b.attempted_at at time zone 'UTC') at time zone 'UTC'
  );

-- Remember which observation won the hour, independently of the latest quote.
alter table public.price_history add column observed_at timestamptz;
update public.price_history h set observed_at=(q.data->>'observedAt')::timestamptz,
    price=(q.data->>'price')::numeric
  from public.quotes q where h.instrument_id=q.data->>'instrumentId' and (q.data->>'price')::numeric > 0
    and h.at=date_trunc('hour',(q.data->>'observedAt')::timestamptz at time zone 'UTC') at time zone 'UTC';

create or replace function public.store_quotes(p_quotes jsonb,p_instruments jsonb default '[]') returns void
language plpgsql security definer set search_path = public,pg_temp as $$
declare row_data jsonb; changed boolean := false;
begin
  perform require_service();
  for row_data in select value from jsonb_array_elements(p_instruments) loop
    insert into instruments(id,data) values(row_data->>'id',row_data) on conflict(id) do nothing;
    changed := changed or found;
  end loop;
  for row_data in select value from jsonb_array_elements(p_quotes) loop
    insert into quotes(id,data) values(row_data->>'id',row_data) on conflict(id) do update set data=excluded.data
    where (excluded.data->>'observedAt')::timestamptz >= (quotes.data->>'observedAt')::timestamptz;
    changed := changed or found;
    -- A market quote is also the hourly point of its instrument's price history.
    if row_data->>'kind' <> 'fx' and (row_data->>'price')::numeric > 0 and exists(select 1 from instruments where id=row_data->>'instrumentId') then
      insert into price_history(instrument_id,at,price,observed_at)
        values(row_data->>'instrumentId',date_trunc('hour',(row_data->>'observedAt')::timestamptz at time zone 'UTC') at time zone 'UTC',(row_data->>'price')::numeric,(row_data->>'observedAt')::timestamptz)
        on conflict(instrument_id,at) do update set price=excluded.price, observed_at=excluded.observed_at
          where price_history.observed_at is null or excluded.observed_at >= price_history.observed_at;
      changed := changed or found;
      perform thin_price_history(row_data->>'instrumentId');
    end if;
  end loop;
  if changed then update profiles set market_revision = market_revision + 1; end if;
end $$;

-- A provider can return an empty or unusable series. Do not permanently close its claim.
create or replace function public.store_price_history(p_points jsonb, p_completed text[]) returns void
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  perform require_service();
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) > 5000 then raise exception 'INVALID_HISTORY'; end if;
  insert into price_history(instrument_id, at, price)
    select point->>'instrumentId', (point->>'at')::timestamptz, (point->>'price')::numeric
    from jsonb_array_elements(p_points) point
    where public.valid_decimal(point->'price') and (point->>'price')::numeric > 0 and (point->>'at')::timestamptz <= now()
      and exists(select 1 from instruments i where i.id = point->>'instrumentId')
    on conflict(instrument_id, at) do nothing;
  if found then update profiles set market_revision = market_revision + 1; end if;
  update price_history_backfills b set completed_at = now() where b.instrument_id = any(p_completed)
    and exists (select from jsonb_array_elements(p_points) point
      where point->>'instrumentId' = b.instrument_id and public.valid_decimal(point->'price')
        and (point->>'price')::numeric > 0 and (point->>'at')::timestamptz <= now());
  perform thin_price_history(id) from unnest(p_completed) id;
end $$;

-- Keep the scheduler's clock-hour slot, but allow a manual retry after one minute.
alter table public.source_refresh_slots add column claimed_at timestamptz;
create or replace function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; next_at timestamptz; manual_fx boolean := p_source = 'fx:manual';
begin
  perform require_service();
  if manual_fx then p_source := 'fx'; end if;
  next_at:=case when p_source in ('fx','crypto') or p_source ~ '^crypto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' + interval '1 hour'
    when p_source='equity' then now()+interval '24 hours'
    when p_source ~ '^bitcoin:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then now()+interval '1 hour' end;
  if next_at is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at,claimed_at) values(p_source,next_at,now())
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at, claimed_at=now()
    where (not manual_fx and source_refresh_slots.next_allowed_at<=now())
      or (manual_fx and (source_refresh_slots.claimed_at is null or source_refresh_slots.claimed_at<=now()-interval '1 minute'))
    returning source into claimed;
  return claimed is not null;
end $$;


-- A balance recorded by the same run cannot resolve that run's price warning.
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

  select coalesce(jsonb_agg(latest.issue order by latest.started_at desc),'[]') into account_errors
  from (
    select distinct on (issue->>'accountId') issue,r.started_at,r.finished_at
    from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
    where r.owner_id=p_owner_id and issue->>'accountId' is not null
    order by issue->>'accountId',r.started_at desc,r.id desc
  ) latest
  join accounts a on a.id::text=latest.issue->>'accountId' and a.owner_id=p_owner_id
  where a.data->>'source' <> 'manual' and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>coalesce(latest.finished_at,latest.started_at)
    );
  return jsonb_set(result,'{accountErrors}',account_errors);
end $$;

commit;
