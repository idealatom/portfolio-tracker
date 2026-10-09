begin;

create function public.get_snapshot_items(p_owner_id uuid,p_snapshot_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform require_service();
  perform authorize_owner(p_owner_id);
  if p_snapshot_ids is null or cardinality(p_snapshot_ids)>20
    or coalesce(array_ndims(p_snapshot_ids),1)>1
    or exists(select 1 from unnest(p_snapshot_ids) id where id is null)
  then raise exception 'INVALID_SNAPSHOT_IDS'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('snapshotId',snapshot_id,'item',data) order by snapshot_id,item_key)
    from snapshot_items where owner_id=p_owner_id and snapshot_id=any(p_snapshot_ids)
  ),'[]'::jsonb);
end $$;

revoke all on function public.get_snapshot_items(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.get_snapshot_items(uuid,uuid[]) to service_role;

commit;
