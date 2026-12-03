-- Keep ERC-20 transfer logs next to the end-of-block balance that was verified by the archive node.
alter table public.holding_history add column transfers jsonb
  check (transfers is null or (source = 'blockscout' and jsonb_typeof(transfers) = 'array' and jsonb_array_length(transfers) <= 1000));

alter function public.get_holding_history(uuid,uuid,text,jsonb) rename to get_holding_balances;
create function public.get_holding_history(p_owner_id uuid, p_position_id uuid, p_source text default null, p_points jsonb default null)
returns jsonb language sql stable set search_path = public,pg_temp as $$
  with evidence as (
    select (p->>'at')::timestamptz as at, p->'transfers' as transfers
    from jsonb_array_elements(p_points) p where p_source='blockscout' and p ? 'transfers'
    union all
    select at, transfers from holding_history where p_points is null and position_id=p_position_id and transfers is not null
  )
  select jsonb_build_object('points', coalesce(jsonb_agg(
    case when evidence.transfers is null then point else point || jsonb_build_object('transfers', evidence.transfers) end
    order by idx), '[]'::jsonb))
  from jsonb_array_elements(get_holding_balances(p_owner_id,p_position_id,p_source,p_points)->'points') with ordinality as b(point,idx)
  left join evidence on evidence.at=(point->>'at')::timestamptz;
$$;

-- Scanning the same log again preserves the latest owner attribution, including a concurrent edit.
-- Notes apply to one exact log and never turn the related transaction into an observed transfer.
create function public.merge_transfer_notes(new_logs jsonb, old_logs jsonb) returns jsonb
language sql immutable set search_path = public,pg_temp as $$
  select jsonb_agg((n.log - 'ownerNote') || case when o.log ? 'ownerNote' then jsonb_build_object('ownerNote',o.log->'ownerNote') else '{}'::jsonb end order by n.idx)
  from jsonb_array_elements(new_logs) with ordinality n(log,idx)
  left join jsonb_array_elements(old_logs) o(log) on n.log - 'ownerNote' = o.log - 'ownerNote';
$$;

alter function public.store_holding_history(uuid,uuid,text,jsonb,integer,timestamptz,bigint) rename to store_holding_balances;
create function public.store_holding_history(p_owner_id uuid, p_position_id uuid, p_source text, p_points jsonb,
  p_version integer default null, p_scan_start timestamptz default null, p_portfolio_version bigint default null)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare saved jsonb;
begin
  saved := store_holding_balances(p_owner_id,p_position_id,p_source,p_points,p_version,p_scan_start,p_portfolio_version);
  if p_source <> 'blockscout' then return saved; end if;
  update holding_history h set transfers = merge_transfer_notes(p->'transfers',h.transfers)
    from jsonb_array_elements(p_points) p where h.position_id=p_position_id and h.source=p_source and h.at=(p->>'at')::timestamptz;
  return get_holding_history(p_owner_id,p_position_id);
end $$;

create function public.annotate_holding_transfer(p_owner_id uuid,p_position_id uuid,p_at timestamptz,p_hash text,p_log_index integer,p_note jsonb,p_previous jsonb)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare saved_logs jsonb; slot integer; log jsonb;
begin
  perform authorize_owner(p_owner_id);
  perform 1 from positions where id=p_position_id and owner_id=p_owner_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select transfers into saved_logs from holding_history where position_id=p_position_id and at=p_at and source='blockscout' for update;
  select (idx-1)::integer, entry into slot, log from jsonb_array_elements(saved_logs) with ordinality t(entry,idx)
    where entry->>'transactionHash'=p_hash and (entry->>'logIndex')::integer=p_log_index;
  if slot is null then raise exception 'NOT_FOUND'; end if;
  if (log->'ownerNote') is distinct from p_previous then raise exception 'VERSION_CONFLICT'; end if;
  log := log - 'ownerNote';
  if p_note is not null then log := log || jsonb_build_object('ownerNote', p_note); end if;
  update holding_history set transfers=jsonb_set(saved_logs,array[slot::text],log)
    where position_id=p_position_id and at=p_at and source='blockscout';
  return get_holding_history(p_owner_id,p_position_id);
end $$;
revoke all on function public.annotate_holding_transfer(uuid,uuid,timestamptz,text,integer,jsonb,jsonb) from public;

create or replace function public.get_backup_portfolio(p_owner_id uuid) returns jsonb
language sql stable set search_path = public,pg_temp as $$
  select get_portfolio(p_owner_id, null, null, false) || jsonb_build_object('holdingHistory',
    coalesce((select jsonb_agg(jsonb_build_object(
      'positionId', h.position_id, 'at', h.at, 'source', h.source,
      'quantity', h.quantity::text, 'unitPriceUsd', h.unit_price_usd::text, 'valueUsd', h.value_usd::text
    ) || case when h.transfers is null then '{}'::jsonb else jsonb_build_object('transfers',h.transfers) end
    order by h.position_id, h.at, h.source)
    from holding_history h join positions p on p.id=h.position_id where p.owner_id=p_owner_id), '[]'::jsonb));
$$;

alter function public.restore_portfolio(uuid,bigint,text,jsonb) rename to restore_portfolio_balances;
create function public.restore_portfolio(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,p_data jsonb) returns jsonb
language plpgsql set search_path = public,pg_temp as $$
declare result jsonb;
begin
  result := restore_portfolio_balances(p_owner_id,p_expected_version,p_idempotency_key,p_data);
  if (result->>'replayed')::boolean then return result; end if;
  update holding_history h set transfers=r->'transfers'
    from jsonb_array_elements(p_data->'holdingHistory') r, positions p
    where r ? 'transfers' and p.id=(r->>'positionId')::uuid and p.owner_id=p_owner_id and h.position_id=p.id
      and h.at=(r->>'at')::timestamptz and h.source=r->>'source';
  return result;
end $$;
revoke all on function public.get_holding_history(uuid,uuid,text,jsonb), public.store_holding_history(uuid,uuid,text,jsonb,integer,timestamptz,bigint) from public;
