begin;

-- Keep the attribution basis out of the JSON returned by ordinary chart and portfolio reads.
alter table public.snapshots add column layer_holdings jsonb;
create function public.split_snapshot_layers() returns trigger language plpgsql as $$
begin
  new.layer_holdings := new.data->'layerHoldings';
  new.data := new.data - 'layerHoldings';
  return new;
end $$;
create trigger split_snapshot_layers before insert on public.snapshots
for each row when (new.data ? 'layerHoldings') execute function public.split_snapshot_layers();

create function public.get_layer_holdings(p_owner_id uuid, p_snapshot_ids uuid[]) returns jsonb
language plpgsql stable security invoker set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  if p_snapshot_ids is null or cardinality(p_snapshot_ids) > 100 then raise exception 'INVALID_SNAPSHOT_IDS'; end if;
  return coalesce((select jsonb_object_agg(id, layer_holdings) from snapshots
    where owner_id = p_owner_id and id = any(p_snapshot_ids) and layer_holdings is not null), '{}'::jsonb);
end $$;
revoke all on function public.get_layer_holdings(uuid,uuid[]) from public;

commit;
