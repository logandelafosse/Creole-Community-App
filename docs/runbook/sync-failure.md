# Sync or import failure

Check `sync_sources`. Owner: Logan. Level: ticket. Thresholds follow `sources.sync_interval_minutes` (60). Warn when a last run failed, no feed is switched on, an active feed hasn't been read yet, or one has had no good read in 3 intervals (3 hours). Fail when an active feed has had no good read in 6 intervals (6 hours), whether it gave errors or never answered. A feed not read since it was switched on counts from then, so a new one that fails once only warns. With no feed on, it warns for as long as that lasts and never fails. For the Nouzòt import: warn when its last run failed, fail when it has also had no good run in 6 intervals.

## What it means

`kv-sources-sync` (each minute) sends at most two due feeds of `sources.feeds` (Jou Jòrdi's) to the `sync-sources` function, which records each result in `sources.feed_state`. The publisher's one row in `sources.sync_state` is worked out from its active feeds: `last_ok_at` is the oldest of theirs, and `last_error` has the last part of the failing feed's address and its code, such as `lapolitik-kr fetch:timeout`. For a feed not read since it was switched on, `last_ok_at` takes the time it was switched on (`feed_state.active_since`), and the code is `not_read_yet` until there is an error or a good read. The row is empty while no feed is on. The Nouzòt import runs only when started by hand and records its result in the same table. A failing source means new articles or library resources stop arriving. `observed` is the number of sources in trouble.

A source with one `feed_url` in its config, and an `events_url`, still works as before and writes `last_ok_at`, `last_error`, `events_ok_at` and `events_error` itself. No source has them now. The Nouzòt export address is a placeholder (`example.com`) until they share theirs.

## First checks

1. `select source_key, last_run_at, last_ok_at, last_error, events_ok_at, events_error from sources.sync_state;`
2. Each feed's own state: [News feeds](news-feeds.md#read-the-feeds-state). Others may fail behind the one that `last_error` names.
3. The source's settings: `select source_key, kind, config from sources.sources;` (`feed_url`, `events_url`, `export_url`).
4. The function's logs in the Supabase dashboard (`sync-sources`). Codes look like `fetch:timeout`, `fetch:provider_refused`, `parse:not_rss`. A feed asked for (`last_run_at`) with no new result and no error means that the function never answered.
5. The publisher's page is active: `select s.source_key, a.status from sources.sources s join actors.actors a on a.actor_id = s.page_actor_id;` While it is `inactive`, none of its feeds is asked for (`last_run_at` stands still, with no new error), and the check warns after 3 hours and fails after 6. Make the page active again, or switch its feeds off.
6. The cron job ran: see [cron job failure](job-failure.md), step 2, for `kv-sources-sync`.

## Fix

- Wrong or moved address: [change the feed's address](news-feeds.md#a-feeds-address-changed). It must be https: `fetch:not_https` means that it redirects to one that isn't.
- One feed is broken for good, or its section is gone: [switch it off](news-feeds.md#switch-a-feed-off).
- The site was down: nothing to do; the next due run retries. To retry now, see [Read a feed now](news-feeds.md#read-a-feed-now) or, for the import, [re-running](rerun-import.md).
- A feed whose format changed (parse errors): the parser in `supabase/functions/sync-sources/` needs a fix.
- Rows an import refused are logged by the function (`row_failed`), with the export's ids and reasons.
