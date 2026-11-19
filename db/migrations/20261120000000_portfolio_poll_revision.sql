begin;

-- A separate revision lets quotes and history invalidate browser reads without changing the edit version.
create table public.portfolio_poll_revision (
  singleton boolean primary key default true check (singleton),
  revision uuid not null default gen_random_uuid(),
  changed_by xid8
);
insert into public.portfolio_poll_revision default values;
revoke all on public.portfolio_poll_revision from public;

create function public.bump_portfolio_poll_revision() returns trigger
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  update portfolio_poll_revision
    set revision=gen_random_uuid(), changed_by=pg_current_xact_id()
    where changed_by is distinct from pg_current_xact_id();
  return null;
end $$;
revoke all on function public.bump_portfolio_poll_revision() from public;

-- Defer the shared revision write to commit, after the portfolio writers have taken their own locks.
-- A rollback leaves the revision and the data unchanged, and a bulk write advances it once per transaction.
do $$
declare relation text;
begin
  foreach relation in array array['accounts','positions','instruments','quotes','observations','snapshots'] loop
    execute format('create constraint trigger portfolio_poll_change after insert or update or delete on public.%I deferrable initially deferred for each row execute function public.bump_portfolio_poll_revision()', relation);
    execute format('create trigger portfolio_poll_truncate after truncate on public.%I for each statement execute function public.bump_portfolio_poll_revision()', relation);
  end loop;
end $$;

create constraint trigger portfolio_poll_profile_change
after insert or delete or update of version, settings, restored_instruments on public.profiles
deferrable initially deferred for each row execute function public.bump_portfolio_poll_revision();

-- Read the revision and any full result from the same database snapshot.
create function public.read_app_portfolio(p_owner_id uuid, p_known_revision text) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare
  current_revision text;
  refresh jsonb;
begin
  perform authorize_owner(p_owner_id);
  select revision::text into strict current_revision from portfolio_poll_revision;
  refresh := get_refresh_status(p_owner_id);
  if p_known_revision = current_revision then
    return jsonb_build_object('unchanged',true,'refresh',refresh);
  end if;
  return jsonb_build_object(
    'revision',current_revision,
    'portfolio',get_portfolio(p_owner_id,'infinity','-infinity',false),
    'history',get_history_status(p_owner_id),
    'refresh',refresh
  );
end $$;
revoke all on function public.read_app_portfolio(uuid,text) from public;

-- The local Supabase stack exposes this RPC to its server role. The standalone app is the schema owner.
do $$ begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on public.portfolio_poll_revision from anon,authenticated,service_role;
    revoke all on function public.bump_portfolio_poll_revision() from anon,authenticated,service_role;
    revoke all on function public.read_app_portfolio(uuid,text) from anon,authenticated;
    grant execute on function public.read_app_portfolio(uuid,text) to service_role;
  end if;
end $$;

commit;
