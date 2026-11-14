begin;

-- The app's plain read no longer carries a year of snapshots; its charts load their own range. Two facts about the
-- saved history are still needed up front: whether any snapshot exists (a restore needs an empty portfolio) and whether
-- any snapshot held a value (the overview offers a first asset until one did).
create function public.get_history_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  return jsonb_build_object(
    'snapshots', exists(select 1 from snapshots where owner_id=p_owner_id),
    'holdings', exists(select 1 from snapshots where owner_id=p_owner_id and coalesce((data->>'totalCount')::numeric,0)>0)
  );
end $$;

revoke all on function public.get_history_status(uuid) from public,anon,authenticated;
grant execute on function public.get_history_status(uuid) to service_role;

commit;
