create or replace function public.resolve_session(p_token_hash text) returns jsonb
language sql stable set search_path = public,pg_temp as $$
  select jsonb_build_object('ownerId',session_owner(),'renewalDue',last_used_at<now()-interval '1 hour')
  from sessions where token_hash=p_token_hash and expires_at>now()
$$;

create function public.renew_session(p_token_hash text) returns timestamptz
language sql set search_path = public,pg_temp as $$
  update sessions set last_used_at=now(),expires_at=now()+interval '90 days'
  where token_hash=p_token_hash and expires_at>now() and last_used_at<now()-interval '1 hour'
  returning expires_at
$$;
