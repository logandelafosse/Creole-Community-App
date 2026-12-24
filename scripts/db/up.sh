#!/usr/bin/env bash
# One step to a local database for ad-hoc queries and single pgTAP files:
# a Postgres server (yours, Docker, or a cluster made in .local/pg from the
# system's Postgres), then a fresh `kv_dev` database with every migration,
# the invariant exemptions, pgTAP (when installed) and the test helpers.
#
#   npm run db:up                     # prints DATABASE_URL and the kv_dev URL
#   DATABASE_URL=... npm run db:up    # use a server you already run
#
# Then: node tools/db/run-tap.mjs "$KV_DEV_URL" supabase/tests/055_*.test.sql
# `npm run db:test` still runs everything from zero, as CI does.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
PORT="${KV_DB_PORT:-54329}"
DB="${KV_DB_NAME:-kv_dev}"
unset PGHOST PGHOSTADDR PGSERVICE # psql would follow them away from DATABASE_URL.

as_pg_owner() {
  # initdb and pg_ctl refuse to run as root.
  if [ "$(id -u)" = "0" ] && id postgres >/dev/null 2>&1; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

# Exit 2: there is no server to use, which says nothing about the migrations.
no_server() {
  echo "$1" >&2
  exit 2
}

if [ -z "${DATABASE_URL:-}" ]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    IMAGE="${DB_IMAGE:-supabase/postgres:17.12.0.009}"
    if ! docker ps --format '{{.Names}}' | grep -qx kv-dev-db; then
      docker rm -f kv-dev-db >/dev/null 2>&1 || true
      docker run -d --name kv-dev-db -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:$PORT:5432" "$IMAGE" >/dev/null ||
        no_server "Docker could not start $IMAGE."
    fi
    DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$PORT/postgres?sslmode=disable"
  else
    BIN=$(pg_config --bindir 2>/dev/null || ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
    if [ -z "$BIN" ] || [ ! -x "$BIN/initdb" ]; then
      no_server "No DATABASE_URL, no Docker, and no Postgres server binaries (initdb) found."
    fi
    # Another worktree's cluster may already answer on this port: use that one.
    if ! psql "postgresql://postgres@127.0.0.1:$PORT/postgres" -X -q -c 'select 1' >/dev/null 2>&1; then
      DATA="$ROOT/.local/pg"
      mkdir -p "$DATA"
      if [ "$(id -u)" = "0" ]; then chown postgres "$DATA"; fi
      if [ ! -f "$DATA/PG_VERSION" ]; then
        as_pg_owner "$BIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null ||
          no_server "initdb could not make a local Postgres in .local/pg."
      fi
      if ! as_pg_owner "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
        as_pg_owner "$BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp" -l "$DATA/server.log" start >/dev/null ||
          no_server "The local Postgres did not start; see .local/pg/server.log."
      fi
    fi
    DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/postgres"
    echo "Local server: $("$BIN/postgres" --version) (CI runs Postgres 17)."
  fi
  for _ in $(seq 1 60); do
    if psql "$DATABASE_URL" -X -q -c 'select 1' >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi

# This drops and creates a database, so look at the address before the first statement.
node --input-type=module -e "import { isLocalUrl } from './tools/db/migrate-lib.mjs';
process.exit(isLocalUrl(process.argv[1]) ? 0 : 1);" "$DATABASE_URL" || {
  echo "DATABASE_URL must be a postgresql:// address on this machine." >&2
  exit 1
}
psql "$DATABASE_URL" -X -q -c 'select 1' >/dev/null 2>&1 || no_server "No Postgres answers at DATABASE_URL."
echo "export DATABASE_URL='$DATABASE_URL'"
psql "$DATABASE_URL" -X -q -c "drop database if exists $DB with (force)" >/dev/null 2>&1
psql "$DATABASE_URL" -X -q -c "create database $DB" >/dev/null
URL=$(printf '%s' "$DATABASE_URL" | sed -E "s#^([a-z]+://[^/?]*)(/[^?]*)?#\\1/$DB#")
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f scripts/db/local-shim.sql >/dev/null
KV_DB_STANDINS=1 SUPABASE_LOCAL_DB_URL="$URL" node scripts/db/migrate.mjs apply --env local >/dev/null
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f supabase/invariant_exemptions.sql >/dev/null
if psql "$URL" -X -q -c 'create extension if not exists pgtap with schema extensions' >/dev/null 2>&1; then
  psql "$URL" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/_helpers.sql >/dev/null
else
  echo "pgTAP is not installed on this server; single test files won't run (npm run db:test will)."
fi
echo "export KV_DEV_URL='$URL'"
