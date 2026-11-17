begin;

-- Hourly market prices per shared instrument: the change column compares prices, not saved portfolio values.
create table public.price_history (
  instrument_id text not null references public.instruments(id) on delete cascade,
  at timestamptz not null,
  price numeric not null check(price > 0),
  primary key(instrument_id, at)
);

-- One history download per newly held crypto token; a failed attempt is retried after a day.
create table public.price_history_backfills (
  instrument_id text primary key references public.instruments(id) on delete cascade,
  attempted_at timestamptz not null,
  completed_at timestamptz
);

alter table public.price_history enable row level security;
alter table public.price_history_backfills enable row level security;
revoke all on table public.price_history, public.price_history_backfills from public, anon, authenticated;
grant all on table public.price_history, public.price_history_backfills to service_role;

-- DeBank's own value of a market-priced wallet holding, kept for the wallet remainder and a missing quote.
alter table public.positions add constraint positions_source_value_check check(
  not data ? 'sourceValueUsd' or coalesce(public.valid_decimal(data->'sourceValueUsd') and data->>'source' = 'debank' and data->>'valuationMode' = 'market', false)
);

-- Each owner's crypto prices refresh hourly; the 55-minute slot lets the five-minute dispatcher keep that rhythm.
alter table public.source_refresh_slots drop constraint source_refresh_slots_source_check;
alter table public.source_refresh_slots add constraint source_refresh_slots_source_check
  check(source in ('fx','crypto','equity') or source ~ '^crypto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

create or replace function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; duration interval;
begin
  perform require_service();
  duration:=case when p_source in ('fx','crypto') then interval '1 hour' when p_source='equity' then interval '24 hours'
    when p_source ~ '^crypto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then interval '55 minutes' end;
  if duration is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at) values(p_source,now()+duration)
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at where source_refresh_slots.next_allowed_at<=now() returning source into claimed;
  return claimed is not null;
end $$;

-- Points older than 35 days thin to the first one of each UTC day.
create function public.thin_price_history(p_instrument_id text) returns void
language sql security definer set search_path = public,pg_temp as $$
  delete from price_history h using (
    select instrument_id, at, row_number() over (partition by instrument_id, date_trunc('day', at at time zone 'UTC') order by at) as n
    from price_history where instrument_id = p_instrument_id and at < now() - interval '35 days'
  ) old where old.n > 1 and h.instrument_id = old.instrument_id and h.at = old.at;
$$;

create or replace function public.store_quotes(p_quotes jsonb,p_instruments jsonb default '[]') returns void
language plpgsql security definer set search_path = public,pg_temp as $$
declare row_data jsonb;
begin
  perform require_service();
  for row_data in select value from jsonb_array_elements(p_instruments) loop
    insert into instruments(id,data) values(row_data->>'id',row_data) on conflict(id) do nothing;
  end loop;
  for row_data in select value from jsonb_array_elements(p_quotes) loop
    insert into quotes(id,data) values(row_data->>'id',row_data) on conflict(id) do update set data=excluded.data
    where (excluded.data->>'observedAt')::timestamptz >= (quotes.data->>'observedAt')::timestamptz;
    -- A market quote is also the hourly point of its instrument's price history.
    if row_data->>'kind' <> 'fx' and (row_data->>'price')::numeric > 0 and exists(select 1 from instruments where id=row_data->>'instrumentId') then
      insert into price_history(instrument_id,at,price)
        values(row_data->>'instrumentId',date_trunc('hour',(row_data->>'observedAt')::timestamptz at time zone 'UTC') at time zone 'UTC',(row_data->>'price')::numeric)
        on conflict(instrument_id,at) do update set price=excluded.price;
      perform thin_price_history(row_data->>'instrumentId');
    end if;
  end loop;
end $$;

create function public.claim_price_backfill(p_instrument_ids text[], p_limit integer) returns text[]
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text[];
begin
  perform require_service();
  with candidates as (
    select i.id from instruments i left join price_history_backfills b on b.instrument_id = i.id
    where i.id = any(p_instrument_ids) and (b.instrument_id is null or (b.completed_at is null and b.attempted_at < now() - interval '1 day'))
    order by i.id limit greatest(0, least(coalesce(p_limit, 0), 10))
  ), marked as (
    insert into price_history_backfills(instrument_id, attempted_at) select id, now() from candidates
    on conflict(instrument_id) do update set attempted_at = excluded.attempted_at
    returning instrument_id
  ) select coalesce(array_agg(instrument_id order by instrument_id), '{}') into claimed from marked;
  return claimed;
end $$;

create function public.store_price_history(p_points jsonb, p_completed text[]) returns void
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
  update price_history_backfills set completed_at = now() where instrument_id = any(p_completed);
  perform thin_price_history(id) from unnest(p_completed) id;
end $$;

-- Price history of the instruments an owner holds at market prices: hourly for the last eight days, four-hourly before.
create function public.get_price_history(p_owner_id uuid, p_from timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  return coalesce((select jsonb_object_agg(instrument_id, points) from (
    select instrument_id, jsonb_agg(jsonb_build_array(extract(epoch from at)::bigint, price::text) order by at) as points
    from (
      select distinct on (h.instrument_id, case when h.at >= now() - interval '8 days' then h.at else date_bin('4 hours', h.at, timestamptz '2000-01-01 00:00:00+00') end)
        h.instrument_id, h.at, h.price
      from price_history h
      where h.at >= greatest(p_from, now() - interval '400 days')
        and h.instrument_id in (select p.data->>'instrumentId' from positions p
          where p.owner_id = p_owner_id and p.data->>'valuationMode' = 'market' and p.data->>'instrumentId' is not null and not (p.data->>'closed')::boolean)
      order by h.instrument_id, case when h.at >= now() - interval '8 days' then h.at else date_bin('4 hours', h.at, timestamptz '2000-01-01 00:00:00+00') end, h.at
    ) thinned
    group by instrument_id
  ) series), '{}'::jsonb);
end $$;

do $$ declare signature regprocedure; begin
  for signature in select unnest(array[
    'public.thin_price_history(text)', 'public.claim_price_backfill(text[],integer)', 'public.store_price_history(jsonb,text[])',
    'public.get_price_history(uuid,timestamptz)', 'public.store_quotes(jsonb,jsonb)', 'public.claim_quote_refresh(text)'
  ])::regprocedure loop
    execute format('revoke all on function %s from public,anon,authenticated', signature);
    execute format('grant execute on function %s to service_role', signature);
  end loop;
end $$;

commit;
