# Re-running a sync or an import

Owner: Logan.

## The library file (no functions needed)

`node scripts/db/import-library.mjs --env dev` loads `data/library/nouzot.json` into the library and the directory, with the same `.env.dev` as `migrate.mjs`. Apply the migrations first. It prints how many resources each language has. Edit the file and run it again to change or add rows; a row taken out of the file stays in the library. For prod, `--env prod`, and type the prod ref back.

## The Nouzòt import (no schedule)

1. Check its export address: `select config ->> 'export_url' from sources.sources where source_key = 'nouzot';`
2. Start a run: `select sources.start_import('nouzot');` It returns true when the call went out, and null when the Vault secrets or pg_net are missing.
3. Check the result: `select last_run_at, last_ok_at, last_error from sources.sync_state where source_key = 'nouzot';` `last_ok_at` moves and `last_error` is empty. Rows the import refused are logged by `sync-sources` as `row_failed` with the export's ids.
4. A run with `announce` off (the default) posts nothing to the feed. Turn announcing on only after checking the backfill (see `docs/agents/session-facts.md`).

Re-running is safe: rows are matched by the export's own ids.

## Jou Jòrdi's feed (each 30 minutes by default)

To fetch now instead of waiting: `update sources.sync_state set last_run_at = null where source_key = 'jou_jordi';` The next minute's tick (`kv-sources-sync`) fetches it. Articles are matched by their feed id, so nothing is posted twice.

After either, `select * from api.health_checks();` shows `sync_sources` passing.
