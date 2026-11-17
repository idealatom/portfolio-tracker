#!/bin/sh
set -eu

# Hold the session lock across all migrations. Each file and its ledger row
# commit together so an interrupted upgrade can be retried.
input=$(mktemp)
trap 'rm -f "$input"' EXIT
cat > "$input" <<'SQL'
select pg_advisory_lock(1831772309);
create schema if not exists portfolio_deploy;
create table if not exists portfolio_deploy.migrations (
  filename text primary key,
  checksum text not null
);
SQL
for file in /migrations/*.sql; do
  name=${file##*/}
  case "$name" in *[!a-zA-Z0-9_.-]*) exit 1;; esac
  digest=$(sha256sum "$file")
  digest=${digest%% *}
  cat >> "$input" <<SQL
select exists(select 1 from portfolio_deploy.migrations where filename = '$name') as applied,
       exists(select 1 from portfolio_deploy.migrations where filename = '$name' and checksum <> '$digest') as changed
\gset
\if :changed
  do \$\$ begin raise exception 'Previously applied migration changed: $name'; end \$\$;
\endif
\if :applied
\else
\echo Applying $name
begin;
\i $file
insert into portfolio_deploy.migrations values ('$name', '$digest');
commit;
\endif
SQL
done
psql -X -v ON_ERROR_STOP=1 -h db -U postgres -d postgres -f "$input"
