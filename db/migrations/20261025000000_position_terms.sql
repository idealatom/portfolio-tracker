begin;

alter table public.positions add constraint positions_entry_price_check check (
  not data ? 'entryPrice' or coalesce(
    public.valid_decimal(data->'entryPrice') and (data->>'entryPrice')::numeric > 0
    and data->>'quantity' is not null and public.valid_decimal(data->'quantity')
    and data->>'direction' = 'asset' and data->>'source' = 'manual', false)
);

alter table public.positions add constraint positions_exit_commissions_check check (
  (not data ? 'feePercent' or coalesce(
    data ? 'entryPrice' and public.valid_decimal(data->'feePercent')
    and (data->>'feePercent')::numeric between 0 and 100, false))
  and (not data ? 'profitFeePercent' or coalesce(
    data ? 'entryPrice' and public.valid_decimal(data->'profitFeePercent')
    and (data->>'profitFeePercent')::numeric between 0 and 100, false))
);

alter table public.positions add constraint positions_locked_check check (
  not data ? 'locked' or (
    jsonb_typeof(data->'locked') = 'boolean'
    and (data->>'locked' <> 'false' or data->>'unlockAt' is null)
  )
);

create function public.get_instrument_quotes(p_instrument_ids text[]) returns jsonb
language plpgsql stable security definer set search_path = public,pg_temp as $$
begin
  perform require_service();
  return coalesce((select jsonb_agg(data order by id) from quotes
    where data->>'instrumentId' = any(p_instrument_ids) and data->>'kind' <> 'fx'), '[]'::jsonb);
end $$;
revoke all on function public.get_instrument_quotes(text[]) from public,anon,authenticated;
grant execute on function public.get_instrument_quotes(text[]) to service_role;

commit;
