alter table public.positions
  drop constraint positions_entry_price_check,
  add constraint positions_entry_price_check check (
    not data ? 'entryPrice' or coalesce(
      public.valid_decimal(data->'entryPrice') and (data->>'entryPrice')::numeric > 0
      and data->>'quantity' is not null and public.valid_decimal(data->'quantity')
      and data->>'direction' = 'asset' and data->>'source' in ('manual','romanson'), false)
  );
