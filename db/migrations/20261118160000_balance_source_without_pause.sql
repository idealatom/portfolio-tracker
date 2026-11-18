begin;

-- An account's balances are kept by hand or by its sync; a sync is no longer paused. A paused account resumes, and
-- turning it manual is what stops its sync, handing its positions over to be kept by hand.
update public.accounts set data = data - 'syncPaused' where data ? 'syncPaused';

alter table public.accounts
  drop constraint accounts_sync_paused_check,
  add constraint accounts_sync_paused_check check (not (data ? 'syncPaused'));

-- An exchange that stops syncing with Binance no longer needs its API key, so the key leaves with the sync.
create function public.forget_binance_connection() returns trigger
language plpgsql security definer set search_path = public,pg_temp as $$
begin
  delete from binance_connections where account_id = new.id and owner_id = new.owner_id;
  return new;
end $$;
revoke all on function public.forget_binance_connection() from public;

create trigger accounts_forget_binance_connection
  after update of data on public.accounts
  for each row when (old.data->>'source' = 'binance' and new.data->>'source' is distinct from 'binance')
  execute function public.forget_binance_connection();

commit;
