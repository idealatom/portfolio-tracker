begin;

-- Run before the first optimized portfolio read on any upgrade path. Manual observations
-- are optional pointers. Historical observations and amounts are never rewritten.
with repaired_accounts as (
  update public.accounts a set version = version + 1,
    data = a.data || jsonb_build_object('observationId', null, 'version', version + 1)
  where a.data->>'source' = 'manual' and a.data->>'observationId' is not null
    and not exists (select from public.observations o where o.owner_id = a.owner_id
      and o.account_id = a.id and o.id::text = lower(a.data->>'observationId'))
  returning owner_id
), repaired_positions as (
  update public.positions p set version = version + 1,
    data = p.data || jsonb_build_object('observationId', null, 'version', version + 1)
  where p.data->>'source' = 'manual' and p.data->>'observationId' is not null
    and not exists (select from public.observations o where o.owner_id = p.owner_id
      and o.account_id = p.account_id and o.id::text = lower(p.data->>'observationId'))
  returning owner_id
)
update public.profiles set version = version + 1
  where id in (select owner_id from repaired_accounts union select owner_id from repaired_positions);

commit;
