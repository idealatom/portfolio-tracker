begin;

-- Personal access tokens connect a user's own AI agent to their portfolio through the MCP endpoint. Only the SHA-256
-- hash of a token is stored: the token itself is shown once, when it is created, and revoking deletes the row.
create table public.agent_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (length(name) between 1 and 80 and name = btrim(name)),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint text not null check (token_hint ~ '^[0-9a-f]{4}$'),
  access text not null check (access in ('read','write')),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index agent_tokens_owner on public.agent_tokens(owner_id, created_at);
alter table public.agent_tokens enable row level security;

create function public.agent_token_json(token public.agent_tokens) returns jsonb
language sql immutable set search_path = public,pg_temp as $$
  select jsonb_build_object('id',token.id,'name',token.name,'hint',token.token_hint,'access',token.access,'createdAt',token.created_at,'lastUsedAt',token.last_used_at)
$$;

create function public.list_agent_tokens(p_owner_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  return coalesce((select jsonb_agg(agent_token_json(t) order by t.created_at desc, t.id) from agent_tokens t where t.owner_id=p_owner_id),'[]');
end $$;

create function public.create_agent_token(p_owner_id uuid,p_name text,p_access text,p_token_hash text,p_token_hint text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare token agent_tokens;
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  -- The profile row serializes concurrent creations so the cap cannot be exceeded.
  perform 1 from profiles where id=p_owner_id for update;
  if (select count(*) from agent_tokens where owner_id=p_owner_id)>=10 then raise exception 'TOKEN_LIMIT_REACHED'; end if;
  insert into agent_tokens(owner_id,name,access,token_hash,token_hint) values(p_owner_id,btrim(p_name),p_access,p_token_hash,p_token_hint) returning * into token;
  return agent_token_json(token);
end $$;

create function public.revoke_agent_token(p_owner_id uuid,p_token_id uuid) returns void
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  perform require_service(); perform authorize_owner(p_owner_id);
  delete from agent_tokens where id=p_token_id and owner_id=p_owner_id;
  if not found then raise exception 'NOT_FOUND'; end if;
end $$;

-- Resolves a presented token to its owner. An inactive profile's tokens stop working at once; the last-use time is
-- written at most once a minute so a busy agent does not turn every read into a write.
create function public.resolve_agent_token(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = public,pg_temp as $$
declare token agent_tokens;
begin
  perform require_service();
  select t.* into token from agent_tokens t join profiles p on p.id=t.owner_id and p.activated where t.token_hash=p_token_hash;
  if not found then return null; end if;
  if token.last_used_at is null or token.last_used_at<now()-interval '1 minute' then
    update agent_tokens set last_used_at=now() where id=token.id;
  end if;
  return jsonb_build_object('id',token.id,'ownerId',token.owner_id,'access',token.access);
end $$;

revoke all on table public.agent_tokens from public,anon,authenticated;
grant all on table public.agent_tokens to service_role;
do $$ declare signature regprocedure; begin
  for signature in select unnest(array[
    'public.agent_token_json(public.agent_tokens)','public.list_agent_tokens(uuid)',
    'public.create_agent_token(uuid,text,text,text,text)','public.revoke_agent_token(uuid,uuid)','public.resolve_agent_token(text)'
  ])::regprocedure loop
    execute format('revoke all on function %s from public,anon,authenticated',signature);
    execute format('grant execute on function %s to service_role',signature);
  end loop;
end $$;

commit;
