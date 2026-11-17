create or replace function public.claim_quote_refresh(p_source text) returns boolean
language plpgsql security definer set search_path = public,pg_temp as $$
declare claimed text; duration interval;
begin
  perform require_service();
  duration:=case p_source when 'fx' then interval '1 hour' when 'crypto' then interval '1 hour' when 'equity' then interval '24 hours' end;
  if duration is null then raise exception 'INVALID_SOURCE'; end if;
  insert into source_refresh_slots(source,next_allowed_at) values(p_source,now()+duration)
    on conflict(source) do update set next_allowed_at=excluded.next_allowed_at where source_refresh_slots.next_allowed_at<=now() returning source into claimed;
  return claimed is not null;
end $$;
