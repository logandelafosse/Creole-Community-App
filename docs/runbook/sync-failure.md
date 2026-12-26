# Sync or import failure

Check `sync_sources`. Owner: Logan. Level: ticket. Thresholds follow `sources.sync_interval_minutes` (30 for now). Warn on any failed run, a feed never synced, or no good feed run in 3 intervals (90 minutes); fail when a source has had no good run for 6 intervals (3 hours; feeds) or its last run failed and no good run is that recent.

## What it means

`kv-sources-sync` (each minute) sends every due feed source (Jou Jòrdi) to the `sync-sources` function, which records the result in `sources.sync_state`: `last_ok_at` on success, the failure's code in `last_error` otherwise, and the events feed's result in `events_ok_at` and `events_error`. The Nouzòt import runs only when started by hand and records its result in the same table. A failing source means new articles, events or library resources stop arriving. `observed` is the number of sources in trouble.

The feed and export addresses are placeholders (`example.com`) until decision K74 and Nouzòt's export: on a hosted project the check fails until they are set.

## First checks

1. `select source_key, last_run_at, last_ok_at, last_error, events_ok_at, events_error from sources.sync_state;`
2. The source's settings: `select source_key, kind, config from sources.sources;` (`feed_url`, `events_url`, `export_url`).
3. The function's logs in the Supabase dashboard (`sync-sources`). Codes look like `fetch:timeout`, `fetch:http_404`, `parse:...`.
4. The cron job ran: see [cron job failure](job-failure.md), step 2, for `kv-sources-sync`.

## Fix

- Wrong or moved address: update the source's config, for example `update sources.sources set config = config || '{"feed_url": "<new address>"}' where source_key = 'jou_jordi';`. The address must be https: `fetch:not_https` means it isn't, or that it redirects to one that isn't.
- The site was down: nothing to do; the next due run retries. To retry now, see [re-running a sync or an import](rerun-import.md).
- A feed whose format changed (parse errors): the parser in `supabase/functions/sync-sources/` needs a fix.
- Rows an import refused are logged by the function (`row_failed`), with the export's ids and reasons.
