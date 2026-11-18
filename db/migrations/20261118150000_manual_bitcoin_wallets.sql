begin;

-- A Bitcoin wallet keeps its account key whether its balance comes from a scan or is entered by hand,
-- like an EVM wallet keeps its address. Only a scanned wallet is held to one synced balance per account.
alter table public.accounts
  drop constraint accounts_bitcoin_check,
  add constraint accounts_bitcoin_check check (case when data->>'kind' = 'bitcoin' then
    data->>'source' in ('bitcoin','manual')
    and (data->>'source' = 'manual' or data->>'valuationMode' = 'detailed')
    and coalesce(data->>'bitcoinXpub', '') ~ '^xpub[1-9A-HJ-NP-Za-km-z]{107}$'
    and coalesce(data->>'bitcoinScanMode', '') in ('auto','legacy','nested-segwit','native-segwit')
  else data->>'source' <> 'bitcoin' and not (data ?| array['bitcoinXpub','bitcoinScanMode']) end),
  -- Every synced account can pause its sync, a Bitcoin scan as well as DeBank and Binance.
  drop constraint accounts_sync_paused_check,
  add constraint accounts_sync_paused_check check (
    not (data ? 'syncPaused') or (data->>'source' in ('debank','bitcoin','binance') and jsonb_typeof(data->'syncPaused') = 'boolean')
  );

commit;
