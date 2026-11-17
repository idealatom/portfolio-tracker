begin;

-- The change column compares each holding with the daily detailed snapshots. It reads only those snapshots, and only
-- the item fields that price a holding, instead of the whole portfolio with every summary snapshot in the range.
create function public.get_position_history(p_owner_id uuid, p_from timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  if p_from is null then raise exception 'INVALID_RANGE'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('timestamp', s.data->'timestamp', 'items', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'positionId', i.data->'positionId', 'name', i.data->'name', 'assetType', i.data->'assetType', 'currency', i.data->'currency',
        'instrumentKey', i.data->'instrumentKey', 'chainId', i.data->'chainId', 'valueUsd', i.data->'valueUsd', 'quantity', i.data->'quantity',
        'unitPrice', i.data->'unitPrice', 'quoteUnitFactor', i.data->'quoteUnitFactor', 'fxRate', i.data->'fxRate'
      )) order by i.item_key)
      from snapshot_items i where i.snapshot_id = s.id), '[]'::jsonb)) order by s.timestamp)
    from snapshots s
    where s.owner_id = p_owner_id and s.timestamp >= greatest(p_from, now() - interval '400 days') and (s.data->>'detailed')::boolean), '[]'::jsonb);
end $$;

revoke all on function public.get_position_history(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.get_position_history(uuid,timestamptz) to service_role;

commit;
