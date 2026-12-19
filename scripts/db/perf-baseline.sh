#!/usr/bin/env bash
# K102 query-plan baseline: a throwaway database on the server in DATABASE_URL
# (as `npm run db:test` without Docker), every migration, then
# scripts/db/perf-baseline.sql. Prints time and buffers per call.
#   DATABASE_URL=postgresql://... bash scripts/db/perf-baseline.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${DATABASE_URL:?set DATABASE_URL to a Postgres server you run (a temporary database is made on it)}"
TEMP_DB="kv_perf_$$"
cleanup() { psql "$DATABASE_URL" -X -q -c "drop database if exists $TEMP_DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT
psql "$DATABASE_URL" -X -q -c "create database $TEMP_DB" >/dev/null
URL=$(printf '%s' "$DATABASE_URL" | sed -E "s#^([a-z]+://[^/?]*)(/[^?]*)?#\\1/$TEMP_DB#")
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f scripts/db/local-shim.sql >/dev/null
KV_DB_STANDINS=1 SUPABASE_LOCAL_DB_URL="$URL" node scripts/db/migrate.mjs apply --env local >/dev/null
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/_helpers.sql >/dev/null
psql "$URL" -X -q -v ON_ERROR_STOP=1 -c 'select version()' -t
psql "$URL" -X -q -v ON_ERROR_STOP=1 -P pager=off -f scripts/db/perf-baseline.sql
