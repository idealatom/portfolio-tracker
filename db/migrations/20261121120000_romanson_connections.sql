alter table public.accounts
  drop constraint accounts_kind_check,
  add constraint accounts_kind_check check (data->>'kind' in ('bank','broker','exchange','evm','bitcoin','a2dao','other')),
  drop constraint accounts_source_check,
  add constraint accounts_source_check check (data->>'source' in ('manual','debank','bitcoin','binance','romanson')),
  add constraint accounts_romanson_check check (
    (data->>'source' <> 'romanson' or (data->>'kind' = 'a2dao' and data->>'valuationMode' = 'detailed' and total_value_usd is null))
    and (not (data ? 'romansonLogin') or (data->>'source' = 'romanson' and coalesce(length(data->>'romansonLogin'),0) between 1 and 128))
  );

create unique index accounts_owner_romanson_login on public.accounts(owner_id,lower(data->>'romansonLogin'))
  where data->>'source' = 'romanson';

alter table public.positions
  drop constraint positions_source_check,
  add constraint positions_source_check check (data->>'source' in ('manual','debank','bitcoin','binance','romanson'));

create table public.romanson_connections (
  account_id uuid primary key,
  owner_id uuid not null,
  password_ciphertext text not null,
  attempted_at timestamptz,
  foreign key (owner_id,account_id) references public.accounts(owner_id,id) on delete cascade
);
revoke all on public.romanson_connections from public;

create function public.save_romanson_account(p_owner_id uuid,p_expected_version bigint,p_idempotency_key text,
  p_state jsonb,p_snapshot jsonb,p_observations jsonb,p_account_id uuid,p_encrypted_password text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare result jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  result := commit_portfolio(p_owner_id,p_expected_version,p_idempotency_key,p_state,p_snapshot,'save_account',p_observations);
  if (result->>'replayed')::boolean then return result; end if;
  insert into romanson_connections(account_id,owner_id,password_ciphertext)
  values(p_account_id,p_owner_id,p_encrypted_password)
  on conflict(account_id) do update set password_ciphertext=excluded.password_ciphertext,attempted_at=null;
  return result;
end $$;

create function public.claim_romanson_refresh(p_owner_id uuid,p_account_id uuid,p_manual boolean) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare connection record; retry_at timestamptz;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select c.password_ciphertext,c.attempted_at,a.data->>'romansonLogin' as login into connection
  from romanson_connections c join accounts a on a.owner_id=c.owner_id and a.id=c.account_id
  where c.owner_id=p_owner_id and c.account_id=p_account_id
    and a.data->>'source'='romanson' and not (a.data->>'archived')::boolean
  for update of c;
  if not found or connection.login is null then return jsonb_build_object('status','missing'); end if;
  retry_at := connection.attempted_at + case when p_manual then interval '1 minute' else interval '1 hour' end;
  if retry_at>now() then return jsonb_build_object('status','cooldown','retryAfter',retry_at); end if;
  update romanson_connections set attempted_at=now() where account_id=p_account_id;
  return jsonb_build_object('status','ready','login',connection.login,'encryptedPassword',connection.password_ciphertext);
end $$;

create function public.forget_romanson_connection() returns trigger
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  delete from romanson_connections where account_id=new.id and owner_id=new.owner_id;
  return new;
end $$;

create trigger accounts_forget_romanson_connection
  after update of data on public.accounts
  for each row when (old.data->>'source' = 'romanson' and new.data->>'source' is distinct from 'romanson')
  execute function public.forget_romanson_connection();

revoke all on function public.save_romanson_account(uuid,bigint,text,jsonb,jsonb,jsonb,uuid,text),
  public.claim_romanson_refresh(uuid,uuid,boolean),public.forget_romanson_connection() from public;

create or replace function public.get_refresh_status(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
declare result jsonb; account_errors jsonb;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  select jsonb_build_object('runId',id,'status',case when status='running' and lease_until<=now() then 'expired' else status end,
    'cursor',cursor,'errors',errors,'startedAt',started_at,'finishedAt',finished_at,
    'nextAvailableAt',case when status='running' then lease_until else started_at+interval '1 minute' end)
  into result from refresh_runs where owner_id=p_owner_id order by started_at desc limit 1;
  if result is null then return null; end if;

  select coalesce(jsonb_agg(latest.issue order by latest.started_at desc),'[]') into account_errors
  from (
    select distinct on (issue->>'accountId') issue,r.started_at
    from refresh_runs r cross join lateral jsonb_array_elements(r.errors) issue
    where r.owner_id=p_owner_id and issue->>'accountId' is not null
    order by issue->>'accountId',r.started_at desc,r.id desc
  ) latest
  join accounts a on a.id::text=latest.issue->>'accountId' and a.owner_id=p_owner_id
  where a.data->>'source' <> 'manual' and not (a.data->>'archived')::boolean
    and not exists (
      select 1 from observations o where o.owner_id=p_owner_id and o.account_id=a.id
        and o.data->>'source'=a.data->>'source' and o.observed_at>=latest.started_at
    );
  return jsonb_set(result,'{accountErrors}',account_errors);
end $$;
