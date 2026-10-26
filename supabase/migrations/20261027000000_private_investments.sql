begin;

alter table public.positions drop constraint positions_data_check1;
alter table public.positions add constraint positions_asset_type_check
  check(data->>'assetType' in ('crypto','equity','fund','cash','private','other'));

alter table public.instruments drop constraint instruments_data_check1;
alter table public.instruments add constraint instruments_asset_type_check
  check(data->>'assetType' in ('crypto','equity','fund','cash','private','other'));

commit;
