begin;

-- A moved manual position used to retain a link to its former account's observation.
-- Keep all observations and historical snapshots, removing only invalid references.
with repaired as (
  update public.positions p set version = version + 1,
    data = p.data || jsonb_build_object('observationId', null, 'version', version + 1)
  where p.data->>'source' = 'manual' and p.data->>'observationId' is not null
    and not exists (select from public.observations o where o.owner_id = p.owner_id
      and o.account_id = p.account_id and o.id = (p.data->>'observationId')::uuid)
  returning owner_id
)
update public.profiles set version = version + 1 where id in (select owner_id from repaired);

create index observations_account_fetched on public.observations
  (account_id, (data->>'source'), (data->>'fetchedAt') desc, id) where position_id is null;
create index snapshots_with_holdings on public.snapshots(owner_id) where coalesce((data->>'totalCount')::numeric,0)>0;

-- Quotes can change without a portfolio edit. Keep the polling revision in the same transaction.
alter table public.profiles add column market_revision bigint not null default 0;

-- Full reads and backups still contain the entire observation log. A normal view needs
-- the latest account check and the exact observations backing the displayed balances.
drop function public.get_portfolio(uuid,timestamptz,timestamptz,boolean);
create function public.get_portfolio(p_owner_id uuid, p_history_from timestamptz default now()-interval '365 days',
  p_history_to timestamptz default now(), p_history_details boolean default false, p_mode text default 'full') returns jsonb
language plpgsql stable set search_path = public,pg_temp as $$
declare
  history jsonb := '[]';
  checks jsonb;
  header jsonb;
begin
  perform authorize_owner(p_owner_id);
  select jsonb_build_object('version',version,'settings',settings) ||
    case when p_mode in ('current','stamp') then jsonb_build_object('marketRevision',market_revision) else '{}'::jsonb end
    into header from profiles where id = p_owner_id;
  if p_mode = 'stamp' then return header; end if;
  if p_mode in ('chart','full') then
    select coalesce(jsonb_agg(s.data || jsonb_build_object('items',
      case when p_history_details then coalesce((select jsonb_agg(si.data order by si.item_key)
        from snapshot_items si where si.snapshot_id = s.id),'[]') else '[]'::jsonb end)
      order by s.timestamp),'[]') into history
    from snapshots s where s.owner_id = p_owner_id
      and (p_history_from is null or s.timestamp >= p_history_from)
      and (p_history_to is null or s.timestamp <= p_history_to);
    if p_mode = 'chart' then return jsonb_build_object('snapshots', history); end if;
    select jsonb_agg(data order by observed_at,id) into checks from observations where owner_id = p_owner_id;
  elsif p_mode in ('current','latest') then
    if p_mode = 'latest' then
      select jsonb_build_array(data || '{"items":[]}'::jsonb) into history from snapshots
        where owner_id = p_owner_id order by timestamp desc limit 1;
    end if;
    with needed as (
      select (data->>'observationId')::uuid as id from accounts where owner_id = p_owner_id
      union select (data->>'observationId')::uuid from positions where owner_id = p_owner_id
      union select (select o.id from observations o where o.account_id = a.id and o.position_id is null
        and o.data->>'source' = a.data->>'source' order by o.data->>'fetchedAt' desc, o.id limit 1)
        from accounts a where a.owner_id = p_owner_id
    )
    select jsonb_agg(o.data order by o.observed_at,o.id) into checks
      from needed join observations o using(id) where o.owner_id = p_owner_id;
  else
    raise exception 'INVALID_READ_MODE';
  end if;
  return header || jsonb_build_object(
    'accounts',coalesce((select jsonb_agg(data order by id) from accounts where owner_id=p_owner_id),'[]'),
    'positions',coalesce((select jsonb_agg(data order by id) from positions where owner_id=p_owner_id),'[]'),
    'instruments',coalesce((select jsonb_agg(i.data order by i.id) from instruments i),'[]') || coalesce((select jsonb_agg(i) from profiles p,jsonb_array_elements(p.restored_instruments) i where p.id=p_owner_id and not exists(select 1 from instruments s where s.id=i->>'id')),'[]'),
    'quotes',coalesce((select jsonb_agg(q.data order by q.id) from quotes q where q.data->>'kind'='fx' or exists(select 1 from positions p where p.owner_id=p_owner_id and p.data->>'instrumentId'=q.data->>'instrumentId')),'[]'),
    'observations',coalesce(checks,'[]'),
    'snapshots',coalesce(history,'[]')
  );
end $$;

commit;
