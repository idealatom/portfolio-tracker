-- Additional dated observations of individual holdings. Portfolio snapshots and current balances are independent.
create table public.holding_history (
  position_id uuid not null references public.positions(id) on delete cascade,
  at timestamptz not null,
  source text not null check (source in ('manual', 'blockscout', 'bitcoin')),
  quantity numeric not null check (quantity >= 0),
  unit_price_usd numeric check (unit_price_usd >= 0),
  value_usd numeric,
  scan_started_at timestamptz,
  primary key (position_id, at, source)
);

create function public.get_holding_history(p_owner_id uuid, p_position_id uuid, p_source text default null, p_points jsonb default null) returns jsonb
language plpgsql stable set search_path = public,pg_temp as $$
declare pos jsonb;
begin
  perform authorize_owner(p_owner_id);
  select data into pos from positions where id=p_position_id and owner_id=p_owner_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object('points', coalesce((
    with proposed as (
      select x.at, x.quantity, coalesce(x."unitPriceUsd", prior.unit_price_usd,
        case when pos->>'valuationMode'='fx' and pos->>'currency'='USD' then 1 end, historic.price) as unit_price_usd
      from jsonb_to_recordset(p_points) x(at timestamptz, quantity numeric, "unitPriceUsd" numeric)
      left join holding_history prior on p_source<>'manual' and prior.position_id=p_position_id and prior.at=x.at and prior.source=p_source
      left join lateral (
        select ph.price * i.quote_unit_factor as price from price_history ph join instruments i on i.id=ph.instrument_id
        where ph.instrument_id=pos->>'instrumentId' and i.data->>'currency'='USD' and ph.at between x.at - interval '4 hours' and x.at
        order by ph.at desc limit 1
      ) historic on x."unitPriceUsd" is null and prior.unit_price_usd is null
    ), balances as (
      select at, source, quantity, unit_price_usd, value_usd from holding_history where position_id=p_position_id and p_points is null
      union all
      select at, p_source, quantity, unit_price_usd,
        case when quantity=0 then 0 when coalesce((pos->>'feePercent')::numeric,0)>0 or coalesce((pos->>'profitFeePercent')::numeric,0)>0 then null
          else quantity * unit_price_usd * (case when pos->>'direction'='liability' then -1 else 1 end) end
      from proposed
    )
    select jsonb_agg(jsonb_build_object('at',at,'source',source,'quantity',quantity::text,'unitPriceUsd',unit_price_usd::text,
      'valueUsd',value_usd::text) order by at) from (
      select distinct on (at) * from balances order by at,(source='manual') desc
    ) preferred
  ), '[]'::jsonb));
end $$;

-- Replace a complete chain scan atomically, including removals after reorgs. A manual edit upserts one timestamp.
create function public.store_holding_history(p_owner_id uuid, p_position_id uuid, p_source text, p_points jsonb,
  p_version integer default null, p_scan_start timestamptz default null, p_portfolio_version bigint default null) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare current_version integer; portfolio_version bigint; resolved_points jsonb;
begin
  perform authorize_owner(p_owner_id);
  -- The portfolio commit takes this same lock first. A concurrent edit can change whether a wallet token maps to a single position.
  select version into portfolio_version from profiles where id=p_owner_id for update;
  if p_portfolio_version is not null and portfolio_version<>p_portfolio_version then raise exception 'VERSION_CONFLICT'; end if;
  select version into current_version from positions where id=p_position_id and owner_id=p_owner_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_version is not null and current_version<>p_version then raise exception 'VERSION_CONFLICT'; end if;
  if p_source not in ('manual','blockscout','bitcoin') or jsonb_typeof(p_points) is distinct from 'array'
    or jsonb_array_length(p_points)>1000 or (p_source='manual' and jsonb_array_length(p_points)<>1)
    or exists(select 1 from jsonb_array_elements(p_points) p where p->>'at' is null or (p->>'at')::timestamptz > now()
      or (p_source<>'manual' and not (p ? 'valueUsd')) or p->>'quantity' is null or not valid_decimal(p->'quantity') or not valid_decimal(p->'unitPriceUsd')) then raise exception 'INVALID_HOLDING_HISTORY'; end if;

  if p_source<>'manual' and exists(select 1 from holding_history where position_id=p_position_id and source=p_source and scan_started_at>p_scan_start) then
    raise exception 'VERSION_CONFLICT';
  end if;
  -- A portable backup stores each dated observation with the historical price the user saw when it was saved.
  -- Chain previews already captured their verified + locally available quotes; manual entries resolve theirs here.
  resolved_points := case when p_source='manual' then get_holding_history(p_owner_id,p_position_id,p_source,p_points)->'points' else p_points end;
  insert into holding_history(position_id,at,source,quantity,unit_price_usd,value_usd,scan_started_at)
    select p_position_id,(p->>'at')::timestamptz,p_source,(p->>'quantity')::numeric,(p->>'unitPriceUsd')::numeric,(p->>'valueUsd')::numeric,p_scan_start
    from jsonb_array_elements(resolved_points) p
    on conflict(position_id,at,source) do update set quantity=excluded.quantity,scan_started_at=excluded.scan_started_at,
      unit_price_usd=excluded.unit_price_usd,value_usd=excluded.value_usd;
  if p_source<>'manual' then
    delete from holding_history where position_id=p_position_id and source=p_source and at not in (
      select (p->>'at')::timestamptz from jsonb_array_elements(p_points) p);
  end if;
  return get_holding_history(p_owner_id,p_position_id);
end $$;

revoke all on table public.holding_history from public;
revoke all on function public.get_holding_history(uuid,uuid,text,jsonb), public.store_holding_history(uuid,uuid,text,jsonb,integer,timestamptz,bigint) from public;
