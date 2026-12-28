#!/usr/bin/env bash
# Tests the database from zero: start a throwaway Postgres, apply every
# migration in order, then run every pgTAP file in supabase/tests/.
#
#   npm run db:test                 # Docker (or Podman): supabase/postgres container
#   DATABASE_URL=... npm run db:test   # no Docker: use a server you already run
#                                      # (a fresh database is created on it)
#   DB_TYPES_CHECK=1 npm run db:test   # also regenerate api types and fail on drift
#   KV_ALLOW_TAP_SKIP=1                # allow pgTAP `# SKIP` tests (run-tap.mjs fails on them
#                                      # otherwise, except the two listed there for the CI image);
#                                      # also lets the Docker run start when the Storage and
#                                      # Realtime tables are missing. Needed with DATABASE_URL
#                                      # only if a test skips on your server.
#   DB_TYPES_OUT=path                  # with DB_TYPES_CHECK, also write the generated file
#                                      # there (CI uploads it; `npm run types:pull` fetches it)
#
# CI runs it with DB_TYPES_CHECK=1 (job `db`).
set -euo pipefail

cd "$(dirname "$0")/../.."
ROOT=$(pwd)
IMAGE="${DB_IMAGE:-supabase/postgres:17.12.0.009@sha256:284152f16ba3f38a86092f53e7b9b7a42a32d01ef9f1f23d430413a1af3b22a5}"
TYPES_FILE=packages/kernel/src/database.types.ts
CONTAINER=""
# Docker when its daemon answers, else Podman (same CLI).
CE=docker
if ! docker info >/dev/null 2>&1 && command -v podman >/dev/null 2>&1; then CE=podman; fi
TEMP_DB=""
ADMIN_URL=""

cleanup() {
  if [ -n "$CONTAINER" ]; then $CE rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
  if [ -n "$TEMP_DB" ]; then psql "$ADMIN_URL" -X -q -c "drop database if exists $TEMP_DB" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

if [ -n "${DATABASE_URL:-}" ]; then
  ADMIN_URL="$DATABASE_URL"
  TEMP_DB="kv_test_$$"
  psql "$ADMIN_URL" -X -q -c "create database $TEMP_DB" >/dev/null
  # Same server, new database name (keeps any ?host=... query).
  URL=$(printf '%s' "$ADMIN_URL" | sed -E "s#^([a-z]+://[^/?]*)(/[^?]*)?#\\1/$TEMP_DB#")
  echo "Using $TEMP_DB on the server in DATABASE_URL (Supabase roles and auth stubbed)."
  psql "$URL" -X -q -v ON_ERROR_STOP=1 -f scripts/db/local-shim.sql >/dev/null
else
  CONTAINER="kv-pgtap-$$"
  echo "Starting $IMAGE ..."
  $CE run -d --name "$CONTAINER" -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 "$IMAGE" >/dev/null
  PORT=$($CE port "$CONTAINER" 5432/tcp | head -1 | sed 's/.*://')
  URL="postgresql://postgres:postgres@127.0.0.1:$PORT/postgres?sslmode=disable"
  for _ in $(seq 1 60); do
    if psql "$URL" -X -q -c 'select 1' >/dev/null 2>&1; then break; fi
    sleep 1
  done
  psql "$URL" -X -q -c 'select 1' >/dev/null
  # The image's storage and realtime schemas are empty and owned by
  # supabase_admin. As that role, let postgres (the migration runner) create
  # there and the API roles use the schemas, then add the stand-ins that the
  # Storage and Realtime policies need.
  SUPER_URL=$(printf '%s' "$URL" | sed 's#//postgres:#//supabase_admin:#')
  if [ "$(psql "$URL" -X -q -t -A -c "select to_regclass('storage.objects') is not null and to_regclass('realtime.messages') is not null")" != "t" ]; then
    echo "Adding the Storage and Realtime stand-ins (the image has empty schemas) ..."
    psql "$SUPER_URL" -X -q -v ON_ERROR_STOP=1 -c 'grant create on schema storage, realtime to postgres; grant usage on schema storage, realtime to anon, authenticated, service_role' >/dev/null
    psql "$URL" -X -q -v ON_ERROR_STOP=1 -f scripts/db/storage-realtime-shim.sql >/dev/null
  fi
  if [ "$(psql "$URL" -X -q -t -A -c "select to_regclass('storage.objects') is not null and to_regclass('realtime.messages') is not null")" != "t" ]; then
    if [ "${KV_ALLOW_TAP_SKIP:-0}" = "1" ]; then
      echo "Warning: Storage/Realtime tables are missing; their pgTAP checks will skip (allowed by KV_ALLOW_TAP_SKIP=1)."
    else
      echo "Storage/Realtime tables are missing, so the 031, 074 and 101 policy checks would skip. Set KV_ALLOW_TAP_SKIP=1 to allow that." >&2
      exit 1
    fi
  fi
fi

BASE_REF="${DB_BASE_REF:-origin/main}"
if git rev-parse --verify --quiet "$BASE_REF" >/dev/null; then
  node tools/db/check-migrations.mjs "$BASE_REF"
else
  echo "Skipping the changed-migration check: $BASE_REF not found (CI always runs it)."
fi

echo "Applying migrations with the migration runner ..."
if [ -n "$TEMP_DB" ]; then export KV_DB_STANDINS=1; fi
SUPABASE_LOCAL_DB_URL="$URL" node scripts/db/migrate.mjs apply --env local
SUPABASE_LOCAL_DB_URL="$URL" node scripts/db/migrate.mjs status --env local
SUPABASE_LOCAL_DB_URL="$URL" node scripts/db/migrate.mjs verify --env local

echo "Applying supabase/invariant_exemptions.sql ..."
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f supabase/invariant_exemptions.sql >/dev/null

echo "Checking supabase/seed.sql applies (rolled back) ..."
{ echo 'begin;'; cat supabase/seed.sql; echo 'rollback;'; } | psql "$URL" -X -q -v ON_ERROR_STOP=1 >/dev/null

echo "Checking who can see and do what (docs/security/access-rules.md) ..."
node tools/db/access-rules.mjs "$URL" --check

echo "Running pgTAP ..."
psql "$URL" -X -q -v ON_ERROR_STOP=1 -c 'create extension if not exists pgtap with schema extensions' >/dev/null
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/_helpers.sql >/dev/null
node tools/db/run-tap.mjs "$URL" supabase/tests/*.test.sql

echo "Checking limits with parallel connections ..."
node scripts/db/test-parallel.mjs "$URL"

echo "Checking the library import ..."
bash scripts/db/test-library-import.sh "$URL"

if [ "${DB_TYPES_CHECK:-0}" = "1" ]; then
  echo "Checking $TYPES_FILE ..."
  GENERATED=$(mktemp)
  supabase gen types typescript --db-url "$URL" --schema api > "$GENERATED"
  if [ -n "${DB_TYPES_OUT:-}" ]; then
    mkdir -p "$(dirname "$DB_TYPES_OUT")"
    cp "$GENERATED" "$DB_TYPES_OUT"
  fi
  if ! diff -u "$TYPES_FILE" "$GENERATED"; then
    echo "::error file=$TYPES_FILE::Generated types differ from the committed file. Run npm run types:gen to write it here, or npm run types:pull to fetch it from this CI run, or copy it from below."
    echo "----- generated $TYPES_FILE -----"
    cat "$GENERATED"
    exit 1
  fi
  echo "Types match."
fi
echo "Database tests passed."
