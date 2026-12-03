-- Read positions and their dated balances at the same database snapshot. Large immutable
-- snapshot items are still loaded separately, in batches by the captured snapshot IDs.
create function public.get_backup_portfolio(p_owner_id uuid) returns jsonb
language sql stable set search_path = public,pg_temp as $$
  select get_portfolio(p_owner_id, null, null, false) || jsonb_build_object('holdingHistory',
    coalesce((select jsonb_agg(jsonb_build_object(
      'positionId', h.position_id, 'at', h.at, 'source', h.source,
      'quantity', h.quantity::text, 'unitPriceUsd', h.unit_price_usd::text, 'valueUsd', h.value_usd::text
    ) order by h.position_id, h.at, h.source)
    from holding_history h join positions p on p.id = h.position_id
    where p.owner_id = p_owner_id), '[]'::jsonb));
$$;

-- Keep the existing restore's empty-portfolio, replay and locking semantics.
alter function public.restore_portfolio(uuid,bigint,text,jsonb) rename to restore_portfolio_snapshots;
create function public.restore_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_data jsonb) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare result jsonb; expected integer; copied integer;
begin
  result := restore_portfolio_snapshots(p_owner_id, p_expected_version, p_idempotency_key, p_data);
  if (result->>'replayed')::boolean then return result; end if;
  expected := coalesce(jsonb_array_length(p_data->'holdingHistory'), 0);
  if expected > 0 then
    insert into holding_history(position_id, at, source, quantity, unit_price_usd, value_usd)
    select p.id, r.at, r.source, r.quantity, r."unitPriceUsd", r."valueUsd"
    from jsonb_to_recordset(p_data->'holdingHistory') as r("positionId" uuid, at timestamptz, source text, quantity numeric, "unitPriceUsd" numeric, "valueUsd" numeric)
    join positions p on p.id = r."positionId" and p.owner_id = p_owner_id;
    get diagnostics copied = row_count;
    if copied <> expected then raise exception 'INVALID_HISTORICAL_POSITION'; end if;
  end if;
  return result;
end $$;
