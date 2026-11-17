begin;

-- Earlier history downloads loaded four-hour points only. Loading each held token again adds the last seven days hourly;
-- points already stored are kept.
delete from public.price_history_backfills;

commit;
