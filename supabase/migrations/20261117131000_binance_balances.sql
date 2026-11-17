begin;

-- Keep the allowed sources of both the base schema and local installations with Bitcoin support.
do $$
declare source_check record;
begin
  for source_check in
    select conrelid::regclass as relation, conname, pg_get_expr(conbin, conrelid) as rule
    from pg_constraint
    where contype = 'c' and conrelid in ('public.accounts'::regclass, 'public.positions'::regclass)
      and pg_get_expr(conbin, conrelid) like '%source%manual%debank%'
  loop
    execute format('alter table %s drop constraint %I, add constraint %I check ((%s) or data->>''source'' = ''binance'')',
      source_check.relation, source_check.conname, source_check.conname, source_check.rule);
  end loop;

  select pg_get_expr(conbin, conrelid) as rule into source_check
  from pg_constraint where conrelid = 'public.source_refresh_slots'::regclass and conname = 'source_refresh_slots_source_check';
  execute format('alter table public.source_refresh_slots drop constraint source_refresh_slots_source_check,
    add constraint source_refresh_slots_source_check check ((%s) or source ~ %L)',
    source_check.rule, '^binance:(retry:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
end $$;

alter table public.accounts add constraint accounts_binance_check check (data->>'source' <> 'binance' or
    (data->>'kind' = 'exchange' and data->>'valuationMode' = 'detailed' and data->>'totalValueUsd' is null));
create unique index accounts_binance_owner on public.accounts(owner_id) where data->>'source' = 'binance';

create function public.claim_binance_refresh(p_owner_id uuid, p_manual boolean, p_retry_after timestamptz default null) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text;
begin
  perform require_service();
  if p_retry_after is not null then
    insert into source_refresh_slots(source, next_allowed_at) values ('binance:retry:' || p_owner_id, p_retry_after)
    on conflict(source) do update set next_allowed_at = greatest(source_refresh_slots.next_allowed_at, excluded.next_allowed_at);
    return false;
  end if;
  if exists(select 1 from source_refresh_slots where source = 'binance:retry:' || p_owner_id and next_allowed_at > now()) then
    return false;
  end if;
  -- Both entry points share a one-minute cooldown. A manual attempt also counts for its current clock hour.
  insert into source_refresh_slots(source, next_allowed_at)
  values ('binance:' || p_owner_id, now() + interval '1 minute')
  on conflict(source) do update set next_allowed_at = excluded.next_allowed_at
    where source_refresh_slots.next_allowed_at <= now() and
      (p_manual or date_trunc('hour', source_refresh_slots.next_allowed_at - interval '1 minute', 'UTC') < date_trunc('hour', now(), 'UTC'))
  returning source into claimed;
  return claimed is not null;
end $$;

revoke all on function public.claim_binance_refresh(uuid,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.claim_binance_refresh(uuid,boolean,timestamptz) to service_role;

commit;
