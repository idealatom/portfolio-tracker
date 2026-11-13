begin;

-- Exchange rates and each owner's crypto prices refresh once per clock hour: a claim opens again at the top of the
-- next hour, so the five-minute dispatcher refreshes every source between hh:00 and hh:05 instead of drifting.
create or replace function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; next_at timestamptz;
begin
  perform require_service();
  next_at:=case when p_source in ('fx','crypto') or p_source ~ '^crypto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' + interval '1 hour'
    when p_source='equity' then now()+interval '24 hours' end;
  if next_at is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at) values(p_source,next_at)
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at where source_refresh_slots.next_allowed_at<=now() returning source into claimed;
  return claimed is not null;
end $$;

-- Every held instrument's history loads in one run; one that failed is tried again in the next hourly run.
create or replace function public.claim_price_backfill(p_instrument_ids text[], p_limit integer) returns text[]
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text[];
begin
  perform require_service();
  with candidates as (
    select i.id from instruments i left join price_history_backfills b on b.instrument_id = i.id
    where i.id = any(p_instrument_ids) and (b.instrument_id is null or (b.completed_at is null and b.attempted_at < now() - interval '55 minutes'))
    order by i.id limit greatest(0, coalesce(p_limit, 0))
  ), marked as (
    insert into price_history_backfills(instrument_id, attempted_at) select id, now() from candidates
    on conflict(instrument_id) do update set attempted_at = excluded.attempted_at
    returning instrument_id
  ) select coalesce(array_agg(instrument_id order by instrument_id), '{}') into claimed from marked;
  return claimed;
end $$;

revoke all on function public.claim_quote_refresh(text) from public,anon,authenticated;
grant execute on function public.claim_quote_refresh(text) to service_role;
revoke all on function public.claim_price_backfill(text[],integer) from public,anon,authenticated;
grant execute on function public.claim_price_backfill(text[],integer) to service_role;

commit;
