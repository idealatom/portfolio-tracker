-- Account-level ERC-20 evidence is independent of positions, prices and portfolio snapshots.
create table wallet_transfer_logs (
  account_id uuid not null references accounts(id) on delete cascade,
  wallet_address text not null,
  chain_id text not null check (chain_id in ('1','10')),
  tx_hash text not null,
  log_index integer not null,
  at timestamptz not null,
  entry jsonb not null,
  primary key (account_id,wallet_address,chain_id,tx_hash,log_index),
  check (wallet_address = entry->>'from' or wallet_address = entry->>'to')
);
create index wallet_transfer_time on wallet_transfer_logs(account_id,wallet_address,at desc,chain_id desc,tx_hash desc);
create index wallet_transfer_asset_time on wallet_transfer_logs(chain_id,(entry->>'tokenId'),at desc,tx_hash desc);
create index wallet_transfer_sender on wallet_transfer_logs((entry->>'from'),at desc,chain_id desc,tx_hash desc);
create index wallet_transfer_recipient on wallet_transfer_logs((entry->>'to'),at desc,chain_id desc,tx_hash desc);
create table wallet_transfer_scans (
  account_id uuid not null references accounts(id) on delete cascade,
  wallet_address text not null,
  chain_id text not null check (chain_id in ('1','10')),
  version integer not null default 0,
  checked_at timestamptz,
  complete_through timestamptz,
  scan jsonb,
  error text,
  primary key (account_id,wallet_address,chain_id)
);

create function public.get_wallet_scan(p_owner_id uuid,p_account_id uuid,p_address text,p_chain_id text)
returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  perform 1 from accounts where id=p_account_id and owner_id=p_owner_id and lower(data->>'address')=p_address;
  if not found then raise exception 'NOT_FOUND'; end if;
  return coalesce((select jsonb_build_object('version',version,'completeThrough',complete_through,'scan',scan) from wallet_transfer_scans
    where account_id=p_account_id and wallet_address=p_address and chain_id=p_chain_id),jsonb_build_object('version',0,'completeThrough',null,'scan',null));
end $$;

create function public.store_wallet_scan(p_owner_id uuid,p_account_id uuid,p_address text,p_chain_id text,p_version integer,
  p_events jsonb,p_scan jsonb,p_complete timestamptz,p_error text)
returns boolean language plpgsql set search_path=public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  perform 1 from accounts where id=p_account_id and owner_id=p_owner_id and lower(data->>'address')=p_address
    and data->>'kind'='evm' and data->>'source'='debank' and not (data->>'archived')::boolean for share;
  if not found then return false; end if;
  insert into wallet_transfer_scans(account_id,wallet_address,chain_id) values(p_account_id,p_address,p_chain_id) on conflict do nothing;
  update wallet_transfer_scans set version=version+1,checked_at=clock_timestamp(),scan=p_scan,complete_through=p_complete,error=p_error
    where account_id=p_account_id and wallet_address=p_address and chain_id=p_chain_id and version=p_version;
  if not found then return false; end if;
  insert into wallet_transfer_logs(account_id,wallet_address,chain_id,tx_hash,log_index,at,entry)
    select p_account_id,p_address,p_chain_id,e->>'txHash',(e->>'logIndex')::integer,(e->>'at')::timestamptz,e
    from jsonb_array_elements(p_events) e
    on conflict(account_id,wallet_address,chain_id,tx_hash,log_index) do update set at=excluded.at,entry=excluded.entry;
  return true;
end $$;

create function public.get_wallet_activity(p_owner_id uuid,p_account_id uuid default null,p_before jsonb default null)
returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
begin
  perform authorize_owner(p_owner_id);
  if p_account_id is not null and not exists(select 1 from accounts where id=p_account_id and owner_id=p_owner_id) then raise exception 'NOT_FOUND'; end if;
  return (
    with wallets as (
      select id,lower(data->>'address') address from accounts where owner_id=p_owner_id and data->>'kind'='evm'
    ), restored as (
      select i from profiles p cross join lateral jsonb_array_elements(p.restored_instruments) i where p.id=p_owner_id
    ), identities as (
      select coalesce(nullif(p.data->'privateInstrument','null'::jsonb),i.data,r.i) instrument from positions p
      left join instruments i on i.id=p.data->>'instrumentId'
      left join restored r on r.i->>'id'=p.data->>'instrumentId'
      where p.owner_id=p_owner_id
    ), tracked as (
      select distinct instrument->>'chainId' chain_id,lower(instrument->>'contractAddress') token_id from identities
      where instrument->>'assetType'='crypto' and instrument->>'native'='false'
        and instrument->>'chainId' in ('1','10') and instrument->>'contractAddress' ~* '^0x[0-9a-f]{40}$'
    ), records as not materialized (
      select l.* from wallet_transfer_logs l join wallets w on l.account_id=w.id and l.wallet_address=w.address
      join tracked t on t.chain_id=l.chain_id and t.token_id=l.entry->>'tokenId'
      where l.entry->>'rawQuantity'<>'0'
    ), page as (
      select distinct at,chain_id,tx_hash from records
      where (p_account_id is null or (select address from wallets where id=p_account_id) in (entry->>'from',entry->>'to'))
        and (p_before is null or (at,chain_id,tx_hash) < ((p_before->>'at')::timestamptz,p_before->>'chainId',p_before->>'txHash'))
      order by at desc,chain_id desc,tx_hash desc limit 31
    ), shown as (select * from page order by at desc,chain_id desc,tx_hash desc limit 30),
    logs as (select distinct on (r.chain_id,r.tx_hash,r.log_index) r.chain_id,r.tx_hash,r.log_index,r.entry
      from records r join shown using(at,chain_id,tx_hash) order by r.chain_id,r.tx_hash,r.log_index,r.account_id),
    events as (
      select s.at,s.chain_id,s.tx_hash,jsonb_build_object('at',s.at,'chainId',s.chain_id,'txHash',s.tx_hash,
        'blockNumber',max((l.entry->>'blockNumber')::bigint),'movements',jsonb_agg(
          (l.entry - '{at,blockHash,blockNumber,chainId,txHash}'::text[]) || jsonb_strip_nulls(jsonb_build_object(
            'fromAccountId',(select id from wallets where address=l.entry->>'from' order by id limit 1),
            'toAccountId',(select id from wallets where address=l.entry->>'to' order by id limit 1))) order by l.log_index)) item
      from shown s join logs l using(chain_id,tx_hash) group by s.at,s.chain_id,s.tx_hash
    )
    select jsonb_build_object('events',coalesce((select jsonb_agg(item order by at desc,chain_id desc,tx_hash desc) from events),'[]'::jsonb),
      'nextBefore',case when (select count(*) from page)>30 then (select jsonb_build_object('at',at,'chainId',chain_id,'txHash',tx_hash)
        from shown order by at,chain_id,tx_hash limit 1) end,
      'scans',coalesce((select jsonb_agg(jsonb_build_object('accountId',w.id,'chainId',s.chain_id,'checkedAt',s.checked_at,
        'completeThrough',s.complete_through,'pending',s.scan is not null,'error',s.error) order by w.id,s.chain_id)
        from wallet_transfer_scans s join wallets w on w.id=s.account_id and w.address=s.wallet_address
        where p_account_id is null or w.id=p_account_id),'[]'::jsonb)));
end $$;
revoke all on wallet_transfer_logs,wallet_transfer_scans from public;
revoke all on function public.get_wallet_scan(uuid,uuid,text,text), public.store_wallet_scan(uuid,uuid,text,text,integer,jsonb,jsonb,timestamptz,text),
  public.get_wallet_activity(uuid,uuid,jsonb) from public;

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
    where p.owner_id = p_owner_id), '[]'::jsonb), 'walletTransfers', coalesce((
    select jsonb_agg(l.entry || jsonb_build_object('accountId', l.account_id, 'walletAddress', l.wallet_address)
      order by l.account_id, l.at, l.chain_id, l.tx_hash, l.log_index)
    from wallet_transfer_logs l join accounts a on a.id = l.account_id where a.owner_id = p_owner_id
  ), '[]'::jsonb));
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
  insert into wallet_transfer_logs(account_id,wallet_address,chain_id,tx_hash,log_index,at,entry)
    select a.id,r->>'walletAddress',r->>'chainId',r->>'txHash',(r->>'logIndex')::integer,(r->>'at')::timestamptz,
      r - '{walletAddress,accountId}'::text[] from jsonb_array_elements(p_data->'walletTransfers') r
    join accounts a on a.id=(r->>'accountId')::uuid and a.owner_id=p_owner_id;
  get diagnostics copied = row_count;
  if copied <> coalesce(jsonb_array_length(p_data->'walletTransfers'),0) then raise exception 'INVALID_WALLET_TRANSFER'; end if;
  return result;
end $$;
