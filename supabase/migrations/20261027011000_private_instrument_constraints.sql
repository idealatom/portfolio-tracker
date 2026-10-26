begin;

alter table public.instruments drop constraint instruments_data_check;
alter table public.instruments add constraint instruments_private_data_check
  check(not data ? 'ownerId' and not data ? 'note');

commit;
