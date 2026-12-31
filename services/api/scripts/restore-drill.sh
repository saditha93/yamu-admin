#!/usr/bin/env bash
# Synthetic local QA only. No credentials, hosted URLs or preexisting target.
set -euo pipefail
umask 077
port=${1:?Specify local QA PostgreSQL port}
[[ $port =~ ^[0-9]{1,5}$ ]] || exit 2
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER="$(whoami)" PGDATABASE=yamu_test
work=$(mktemp -d)
target="yamu_restore_$$_$RANDOM"
created=0
cleanup(){
  rm -f "$work/sample.dump"
  rmdir "$work"
  if [[ $created == 1 ]]; then dropdb "$target"; fi
}
trap cleanup EXIT
pg_dump -Fc --no-owner --no-acl -f "$work/sample.dump" yamu_test
createdb --template=template0 "$target"
created=1
pg_restore --exit-on-error --single-transaction --no-owner --no-acl -d "$target" "$work/sample.dump"
snapshot(){
  psql -XAtq -v ON_ERROR_STOP=1 -d "$1" <<'SQL'
SELECT format('SELECT %L, count(*), sum(hashtextextended(to_jsonb(t)::text,0)::numeric) FROM %I.%I t',schemaname||'.'||tablename,schemaname,tablename)
FROM pg_tables WHERE schemaname IN ('auth','yamu') ORDER BY schemaname,tablename
\gexec
SELECT n.nspname,c.relname,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('auth','yamu') AND c.relkind IN ('r','p') ORDER BY 1,2;
SELECT n.nspname,c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true)
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname IN ('auth','yamu') ORDER BY 1,2,3;
SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
FROM pg_policies WHERE schemaname IN ('auth','yamu') ORDER BY 1,2,3;
SELECT schemaname,tablename,indexname,indexdef
FROM pg_indexes WHERE schemaname IN ('auth','yamu') ORDER BY 1,2,3;
SELECT format('SELECT %L,last_value,is_called FROM %I.%I',schemaname||'.'||sequencename,schemaname,sequencename)
FROM pg_sequences WHERE schemaname IN ('auth','yamu') ORDER BY schemaname,sequencename
\gexec
SQL
}
before=$(snapshot yamu_test)
after=$(snapshot "$target")
[[ -n $before && $before == "$after" ]] || { echo 'Restore comparison failed';exit 1; }
psql -XAt -v ON_ERROR_STOP=1 -d "$target" -c "SELECT count(*) || ' migrations restored' FROM yamu.migrations;SELECT count(*) || ' trips restored' FROM yamu.trips"
echo 'QA restore comparison passed'
