#!/usr/bin/env bash
# Checks scripts/db/import-library.mjs against a throwaway local database:
# running it twice adds no duplicates, and one refused row or announcing on
# loads nothing. scripts/db/test-local.sh runs it after pgTAP.
#   bash scripts/db/test-library-import.sh <local database url>
set -euo pipefail
cd "$(dirname "$0")/../.."
URL="$1"
export SUPABASE_LOCAL_DB_URL="$URL"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

sql() { psql "$URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
load() { node scripts/db/import-library.mjs --env local "$@"; }
counts() { sql "select (select count(*) from library.resources) || ' ' || (select count(*) from actors.pages where source = 'nouzot') || ' ' || (select count(*) from content.posts where subject_type = 'resource')"; }
expect() {
  if [ "$2" != "$3" ]; then
    echo "Library import: $1: expected '$3', got '$2'" >&2
    exit 1
  fi
}

WANT=$(node -p 'const d = JSON.parse(require("fs").readFileSync("data/library/nouzot.json", "utf8")); `${d.resources.length} ${d.organizations.length} 0`')
load >/dev/null
expect 'the file loads whole and posts nothing' "$(counts)" "$WANT"
load >/dev/null
expect 'a second run adds no duplicates' "$(counts)" "$WANT"

GOOD='{"external_id": "test-new", "title": "New", "type": "book", "url": "https://example.com/new"}'
echo "{\"resources\": [$GOOD], \"organizations\": [{\"external_id\": \"test-bad\", \"name\": \"\"}]}" >"$TMP/bad.json"
if load --file "$TMP/bad.json" >/dev/null 2>&1; then expect 'a refused row' 'loaded' 'stopped'; fi
expect 'one refused row loads nothing' "$(counts)" "$WANT"

echo "{\"resources\": [$GOOD], \"organizations\": []}" >"$TMP/new.json"
sql "update sources.sources set config = config || '{\"announce\": true}' where source_key = 'nouzot'"
if load --file "$TMP/new.json" >/dev/null 2>&1; then expect 'announcing on' 'loaded' 'stopped'; fi
sql "update sources.sources set config = config || '{\"announce\": false}' where source_key = 'nouzot'"
expect 'announcing on loads nothing' "$(counts)" "$WANT"
echo "Library import checks passed."
