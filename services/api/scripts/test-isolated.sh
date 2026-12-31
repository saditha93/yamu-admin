#!/usr/bin/env bash
# Disposable PostgreSQL cluster for local integration tests and recovery checks.
set -euo pipefail
umask 077
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS PGSSLMODE PGDATABASE PGUSER PGPASSFILE
work=$(mktemp -d /tmp/yamu-test.XXXXXXXX)
cleanup() {
  if [[ -f "$work/data/postmaster.pid" ]]; then
    pg_ctl -D "$work/data" -m fast -w stop || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
export PGHOST=127.0.0.1
PGPORT=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export PGPORT
PGPASSWORD=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")
export PGPASSWORD
printf '%s\n' "$PGPASSWORD" > "$work/password"
initdb -D "$work/data" --locale=C -E UTF8 --auth-local=peer --auth-host=scram-sha-256 --pwfile="$work/password" >/dev/null
pg_ctl -D "$work/data" -l "$work/db.log" -o "-h 127.0.0.1 -p $PGPORT -k $work" -w start
createdb yamu_test
export TEST_DATABASE_URL="postgres://$(whoami)@127.0.0.1:$PGPORT/yamu_test"
psql -X -v ON_ERROR_STOP=1 -d yamu_test -c 'CREATE ROLE yamu_runtime NOLOGIN'
npm test
policies=$(psql -XAt -v ON_ERROR_STOP=1 -d yamu_test -c "SELECT count(*) FROM pg_policies WHERE schemaname='yamu' AND 'yamu_runtime'=ANY(roles)")
[[ $policies -gt 0 ]] || { echo 'Missing runtime policies'; exit 1; }
echo "$policies runtime policies present"
bash scripts/restore-drill.sh "$PGPORT"
