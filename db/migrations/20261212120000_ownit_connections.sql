-- Replace the provider in place. Only a successful OwnIt sync may replace the old holdings.
-- Historical observations and snapshots keep their original provenance.
drop trigger accounts_forget_romanson_connection on public.accounts;
drop function public.forget_romanson_connection();
drop function public.save_romanson_account(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,text);
drop function public.claim_romanson_refresh(uuid,uuid,boolean);
drop table public.romanson_connections;
drop index public.accounts_owner_romanson_login;
alter table public.accounts drop constraint accounts_source_check, drop constraint accounts_romanson_check;
alter table public.positions drop constraint positions_source_check, drop constraint positions_entry_price_check;

update public.accounts set data=(data - 'romansonLogin') || '{"source":"ownit","stale":true}'::jsonb where data->>'source'='romanson';
update public.positions set data=jsonb_set(data,'{source}','"ownit"') where data->>'source'='romanson';

alter table public.accounts
  add constraint accounts_source_check check (data->>'source' in ('manual','debank','bitcoin','binance','ownit')),
  add constraint accounts_ownit_check check (
    (data->>'source' <> 'ownit' or (data->>'kind'='a2dao' and data->>'valuationMode'='detailed' and total_value_usd is null))
    and (not (data ? 'ownitId') or (data->>'source'='ownit' and coalesce(length(data->>'ownitId'),0) between 1 and 128))
  );
create unique index accounts_owner_ownit_id on public.accounts(owner_id,(data->>'ownitId')) where data->>'source'='ownit';

alter table public.positions
  add constraint positions_source_check check (data->>'source' in ('manual','debank','bitcoin','binance','ownit')),
  add constraint positions_fee_amount_check check (
    not data ? 'feeAmount' or (data ? 'entryPrice' and not data ? 'feePercent'
      and data->>'feeAmount' is not null and public.valid_decimal(data->'feeAmount'))
  ),
  add constraint positions_entry_price_check check (
    not data ? 'entryPrice' or coalesce(
      public.valid_decimal(data->'entryPrice') and (data->>'entryPrice')::numeric > 0
      and data->>'quantity' is not null and public.valid_decimal(data->'quantity')
      and data->>'direction' = 'asset' and data->>'source' in ('manual','ownit'), false)
  );

create table public.ownit_connections (
  account_id uuid primary key,
  owner_id uuid not null,
  session_ciphertext text not null,
  attempted_at timestamptz,
  foreign key (owner_id,account_id) references public.accounts(owner_id,id) on delete cascade
);
revoke all on public.ownit_connections from public;

create function public.save_ownit_account(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,
  p_state jsonb,p_snapshot jsonb,p_observations jsonb,p_account_id uuid,p_encrypted_session text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  result := commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_state,p_snapshot,'save_account',p_observations);
  if (result->>'replayed')::boolean then return result; end if;
  insert into ownit_connections(account_id,owner_id,session_ciphertext,attempted_at)
  values(p_account_id,p_owner_id,p_encrypted_session,now())
  on conflict(account_id) do update set session_ciphertext=excluded.session_ciphertext,attempted_at=now();
  return result;
end $$;

create function public.claim_ownit_refresh(p_owner_id uuid,p_account_id uuid,p_manual boolean) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare connection record; retry_at timestamptz;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select c.session_ciphertext,c.attempted_at,a.data->>'ownitId' as ownit_id into connection
  from ownit_connections c join accounts a on a.owner_id=c.owner_id and a.id=c.account_id
  where c.owner_id=p_owner_id and c.account_id=p_account_id
    and a.data->>'source'='ownit' and not (a.data->>'archived')::boolean
  for update of c;
  if not found or connection.ownit_id is null then return jsonb_build_object('status','missing'); end if;
  retry_at := connection.attempted_at + case when p_manual then interval '1 minute' else interval '1 hour' end;
  if retry_at>now() then return jsonb_build_object('status','cooldown','retryAfter',retry_at); end if;
  update ownit_connections set attempted_at=now() where account_id=p_account_id;
  return jsonb_build_object('status','ready','ownitId',connection.ownit_id,'encryptedSession',connection.session_ciphertext);
end $$;

create function public.forget_ownit_connection() returns trigger
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  delete from ownit_connections where account_id=new.id and owner_id=new.owner_id;
  return new;
end $$;

create trigger accounts_forget_ownit_connection
  after update of data on public.accounts
  for each row when (old.data->>'source' = 'ownit' and new.data->>'source' is distinct from 'ownit')
  execute function public.forget_ownit_connection();

revoke all on function public.save_ownit_account(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,text),
  public.claim_ownit_refresh(uuid,uuid,boolean),public.forget_ownit_connection() from public;


-- A sync that lost a race to a reconnect cannot overwrite the new session.
create function public.rotate_ownit_session(p_owner_id uuid,p_account_id uuid,p_previous text,p_next text) returns void
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  update ownit_connections set session_ciphertext=p_next
    where owner_id=p_owner_id and account_id=p_account_id and session_ciphertext=p_previous;
end $$;
revoke all on function public.rotate_ownit_session(uuid,uuid,text,text) from public;
