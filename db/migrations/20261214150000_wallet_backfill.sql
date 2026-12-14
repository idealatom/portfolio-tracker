-- A job is one independently recoverable wallet/network. Its series contain
-- ordered [unix seconds, decimal string] balances and historical USD quotes.
create table wallet_backfills (
  account_id uuid references accounts(id) on delete cascade,
  chain text not null,
  run uuid not null,
  status text not null check (status in ('pending','running','ready','applied','cancelled')),
  since bigint not null default 0,
  lease uuid,
  expires timestamptz,
  attempts integer not null default 0,
  draft jsonb not null default '[]',
  active jsonb not null default '[]',
  previous jsonb,
  active_report jsonb,
  previous_report jsonb,
  report jsonb not null default '{}',
  primary key(account_id,chain)
);

create function public.wallet_backfill(p_owner_id uuid, p_action text, p_run uuid default null,
  p_account uuid default null, p_chains text[] default null, p_start bigint default 0) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  if p_action='read' then
    return coalesce((select jsonb_agg(item order by b.account_id,b.chain,item->>'token')
      from wallet_backfills b join accounts a on a.id=b.account_id
      cross join lateral jsonb_array_elements(b.active) item where a.owner_id=p_owner_id),'[]');
  end if;
  if p_action='start' then
    perform 1 from profiles where id=p_owner_id for update;
    if exists(select from wallet_backfills b join accounts a on a.id=b.account_id where a.owner_id=p_owner_id
      and (p_account is null or b.account_id=p_account) and b.status in ('running','pending','ready')) then
      raise exception 'VERSION_CONFLICT';
    end if;
    insert into wallet_backfills(account_id,chain,run,status,since)
    select a.id,c,p_run,'pending',p_start from accounts a
    cross join lateral unnest(case when a.data->>'source'='bitcoin' then array['btc'] else p_chains end) c
    where a.owner_id=p_owner_id and (p_account is null or a.id=p_account)
      and a.data->>'source' in ('debank','bitcoin') and a.data->>'archived'='false'
    on conflict(account_id,chain) do update set run=excluded.run,status='pending',since=excluded.since,
      draft='[]',report='{}',attempts=0,lease=null,expires=null;
    if not found then raise exception 'NOT_FOUND'; end if;
  elsif p_action in ('apply','undo','cancel') then
    -- Only server-held preview data can be published. A missing/failed chain leaves active unchanged.
    perform 1 from profiles where id=p_owner_id for update;
    if p_action='apply' and exists(select from wallet_backfills b join accounts a on a.id=b.account_id
        where a.owner_id=p_owner_id and b.run=p_run and (b.status in ('pending','running')
        or a.data->>'archived'='true' or a.data->>'source' not in ('debank','bitcoin'))) then raise exception 'VERSION_CONFLICT'; end if;
    update wallet_backfills b set
      previous=case when p_action='apply' and b.draft<>'[]' and b.active<>b.draft then b.active
        when p_action='undo' then null else b.previous end,
      previous_report=case when p_action='apply' and b.draft<>'[]' and b.active<>b.draft then b.active_report
        when p_action='undo' then null else b.previous_report end,
      active_report=case when p_action='apply' and b.draft<>'[]' then b.report
        when p_action='undo' then b.previous_report else b.active_report end,
      report=case when p_action='cancel' then coalesce(b.active_report,'{}')
        when p_action='undo' then coalesce(b.previous_report,'{}')
        when p_action='apply' and b.draft='[]' and b.active<>'[]' then coalesce(b.active_report,'{}')
          || jsonb_build_object('gaps',coalesce(b.report->'gaps','[]') || '["Retained previous history"]'::jsonb)
        else b.report end,
      active=case when p_action='apply' and b.draft<>'[]' then b.draft
        when p_action='undo' then coalesce(b.previous,'[]') else b.active end,
      status=case when p_action='apply' or (p_action='cancel' and b.active<>'[]')
        or (p_action='undo' and coalesce(b.previous,'[]')<>'[]') then 'applied' else 'cancelled' end,
      draft='[]',lease=null,expires=null
    from accounts a where a.id=b.account_id and a.owner_id=p_owner_id and b.run=p_run
      and ((p_action='apply' and b.status='ready') or (p_action='undo' and b.status='applied')
        or (p_action='cancel' and b.status in ('pending','running','ready')));
    if not found then raise exception 'VERSION_CONFLICT'; end if;
  elsif p_action<>'status' then raise exception 'INVALID_REQUEST';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('first',null,'events',0,'assets',0,'unpriced',0,'gaps','[]'::jsonb)
    || b.report || jsonb_build_object('accountId',b.account_id,'chain',b.chain,'run',b.run,'status',b.status,
    'active',b.active<>'[]') order by b.account_id,b.chain)
    from wallet_backfills b join accounts a on a.id=b.account_id where a.owner_id=p_owner_id
    and (p_account is null or a.id=p_account)),'[]');
end $$;

create function public.claim_wallet_backfill(p_lease uuid) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare job wallet_backfills;
begin
  select * into job from wallet_backfills where status='pending' or (status='running' and expires<now())
    order by attempts,case chain when 'btc' then 0 when '1' then 1 when '10' then 2 else 3 end, account_id,chain
    limit 1 for update skip locked;
  if not found then return null; end if;
  update wallet_backfills set status='running',lease=p_lease,expires=now()+interval '6 minutes',attempts=attempts+1
    where account_id=job.account_id and chain=job.chain;
  return (select jsonb_build_object('account',a.data,'chain',job.chain,'start',job.since,'active',job.active,
    'until',(select floor(extract(epoch from min(observed_at))) from observations where account_id=a.id),
    'tokens',(select jsonb_agg(jsonb_build_object('chain',coalesce(i->>'chainId',p.data->>'chainId'),
      'token',case when i->>'native'='true' then 'native' else i->>'contractAddress' end,
      'symbol',coalesce(i->>'symbol',p.data->>'name'),'direct',p.data->>'kind'='standard'
        and p.data->>'direction'='asset' and p.data->>'protocol' is null and p.data->>'pool' is null))
      from positions p left join lateral (select coalesce(p.data->'privateInstrument',
        (select data from instruments where id=p.data->>'instrumentId'),
        (select v from profiles pr,jsonb_array_elements(pr.restored_instruments) v
          where pr.id=a.owner_id and v->>'id'=p.data->>'instrumentId' limit 1)) as i) meta on true
      where p.account_id=a.id))
    from accounts a where a.id=job.account_id);
end $$;

create function public.finish_wallet_backfill(p_lease uuid,p_series jsonb,p_report jsonb,p_retry boolean default false)
returns boolean language plpgsql set search_path = public,pg_temp as $$
begin
  update wallet_backfills set status=case when p_retry and attempts<2 then 'running' else 'ready' end,
    lease=null,expires=now()+interval '45 seconds',draft=p_series,report=p_report
    where lease=p_lease and status='running';
  return found;
end $$;

alter function public.restore_portfolio(uuid,bigint,text,jsonb) rename to restore_before_backfill;
create function public.restore_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_data jsonb)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare result jsonb;
begin
  result:=restore_before_backfill(p_owner_id,p_expected_version,p_idempotency_key,p_data);
  if (result->>'replayed')::boolean then return result; end if;
  insert into wallet_backfills(account_id,chain,run,status,active,report,active_report)
    select id,chain,p_owner_id,'applied',series,coverage,coverage from (
    select a.id,r->>'chain' chain,jsonb_agg(r) series,
      jsonb_build_object('assets',count(*),'events',sum(jsonb_array_length(r->'events')),
        'first',min((r#>>'{events,0,0}')::bigint),'gaps',jsonb_build_array('From backup. Rescan to refresh coverage.')) coverage
    from jsonb_array_elements(p_data->'walletHistory') r join accounts a on a.id=(r->>'accountId')::uuid
    where a.owner_id=p_owner_id group by a.id,r->>'chain') restored;
  return result;
end $$;
revoke all on wallet_backfills from public;
revoke all on function public.wallet_backfill(uuid,text,uuid,uuid,text[],bigint), public.claim_wallet_backfill(uuid),
  public.finish_wallet_backfill(uuid,jsonb,jsonb,boolean), public.restore_portfolio(uuid,bigint,text,jsonb) from public;
