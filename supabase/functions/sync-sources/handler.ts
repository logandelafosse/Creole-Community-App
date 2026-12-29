// sync-sources (K75): sources.sync_tick() posts one due source (sources.sync_request).
// A run fetches the RSS 2.0 feed, reads each item's metadata (never the body) and calls
// api.sync_source once, with the items or the error code. The database does the rest.
// A request with an export_url instead is an import run (K78, importer.ts).
// For a source with an events_url, its iCalendar feed is read after the feed (K86, events.ts).
// A request with a feed_id is one feed of the list instead (feeds/run.ts).

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';
import { eventsConfig, syncEvents } from './events.ts';
import type { EventsAdapter, EventsConfig, EventsResult } from './events.ts';
import { type ArticleItem, parseFeed, type Skip } from './feeds/rss.ts';
import {
  type FeedInput,
  type FeedResult,
  type FeedsAdapter,
  handleFeedRow,
  parseFeedRow,
} from './feeds/run.ts';
import { clamp, isHttps, isLink, isRecord } from './fields.ts';
import {
  type ImportAdapter,
  type ImportCounts,
  type ImportInput,
  parseExport,
} from './importer.ts';

export { type ArticleItem, parseFeed, type Skip, TEASER_MAX } from './feeds/rss.ts';

export interface SyncInput extends EventsConfig {
  source_key: string;
  feed_url: string;
  timeout_ms: number;
  max_bytes: number;
  /** The source's section names (its own words) mapped to section codes. */
  sections: Record<string, string>;
}

export type SyncCounts = Record<'ingested' | 'updated' | 'unchanged' | 'skipped', number>;

export interface SyncAdapter extends ImportAdapter {
  /** The feed's or export's text. Never throws: timeout, network, provider_*, too_large;
   *  not_https when httpsOnly and a redirect left https. */
  fetchFeed(
    url: string,
    limits: { timeoutMs: number; maxBytes: number; accept?: string; httpsOnly?: boolean },
  ): Promise<Result<string>>;
  /** api.sync_source: ingests the items, or records the error code. */
  sync(sourceKey: string, items: ArticleItem[], error: string | null): Promise<Result<SyncCounts>>;
  /** Logs the items left out, by index and id only. */
  skipped(skips: Skip[]): void;
}

// The function ------------------------------------------------------------------------------

const isKey = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(v);

export function parse(body: unknown): Result<SyncInput | ImportInput> {
  if (!isRecord(body)) return err('invalid');
  const { source_key, feed_url, export_url, sections = {} } = body;
  const timeout_ms = clamp(body.timeout_ms, 1000, 60000, 15000);
  if (export_url !== undefined) {
    // The export carries contact details, so it is only fetched over https.
    if (!isKey(source_key) || typeof export_url !== 'string' || !isHttps(export_url)) {
      return err('invalid');
    }
    const max_bytes = clamp(body.max_bytes, 1000, 10_000_000, 10_000_000);
    return ok({ source_key, export_url, timeout_ms, max_bytes });
  }
  const max_bytes = clamp(body.max_bytes, 1000, 10_000_000, 2_000_000);
  if (
    !isKey(source_key) ||
    typeof feed_url !== 'string' ||
    !isLink(feed_url) ||
    !isRecord(sections) ||
    !Object.values(sections).every((code) => typeof code === 'string')
  ) {
    return err('invalid');
  }
  // A bad events config (K86) stops only the events run, which records it.
  const events = eventsConfig(body);
  return ok({ source_key, feed_url, timeout_ms, max_bytes, sections, ...events } as SyncInput);
}

export type SyncResult = SyncCounts & { malformed: number };

/** Records the failure for the next run, then returns its code. */
async function failed(adapter: SyncAdapter, key: string, error: string, code: string) {
  const recorded = await adapter.sync(key, [], error);
  return recorded.ok ? err<SyncResult>(code) : recorded;
}

const JSON_ACCEPT = 'application/json, */*;q=0.1';

/** An import run: fetch the export, send its rows, log the rows the database refused. */
export async function handleImport(
  input: ImportInput,
  adapter: SyncAdapter,
): Promise<Result<ImportCounts>> {
  const { timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  const limits = { timeoutMs, maxBytes, accept: JSON_ACCEPT, httpsOnly: true };
  const key = input.source_key;
  const doc = await adapter.fetchFeed(input.export_url, limits);
  const rows = doc.ok ? parseExport(doc.value) : doc;
  if (!rows.ok) {
    const error = `${doc.ok ? 'parse' : 'fetch'}:${rows.code}`;
    const recorded = await adapter.importSource(key, null, error);
    return recorded.ok ? err(rows.code) : recorded;
  }
  const run = await adapter.importSource(key, rows.value, null);
  if (!run.ok) return run;
  if (run.value === null) return err('unknown');
  if (run.value.failed.length > 0) adapter.rowsFailed(run.value.failed);
  return ok(run.value);
}

export function handle(
  input: SyncInput | ImportInput,
  adapter: SyncAdapter,
): Promise<Result<SyncResult | ImportCounts>> {
  return 'export_url' in input ? handleImport(input, adapter) : handleFeed(input, adapter);
}

export async function handleFeed(
  input: SyncInput,
  adapter: SyncAdapter,
): Promise<Result<SyncResult>> {
  const { timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  // Members read the feed as the source's own words, so it only comes over https. An http
  // address is recorded like a failed fetch, so the source check names it.
  const feed = isHttps(input.feed_url)
    ? await adapter.fetchFeed(input.feed_url, { timeoutMs, maxBytes, httpsOnly: true })
    : err<string>('not_https');
  if (!feed.ok) return failed(adapter, input.source_key, `fetch:${feed.code}`, feed.code);
  const parsed = parseFeed(feed.value, input.sections);
  if (!parsed.ok) return failed(adapter, input.source_key, `parse:${parsed.code}`, parsed.code);

  const { items, skips } = parsed.value;
  if (skips.length > 0) adapter.skipped(skips);
  const synced = await adapter.sync(input.source_key, items, null);
  return synced.ok ? ok({ ...synced.value, malformed: skips.length }) : synced;
}

export type SourceResult = SyncResult & { events?: EventsResult };

/** An import (K78) runs alone; a feed run syncs the feed, then the events feed if the
 *  source has one (K86). Each records its own outcome. */
export async function handleSource(
  input: SyncInput | ImportInput,
  adapter: SyncAdapter & EventsAdapter,
  now = Date.now(),
): Promise<Result<SourceResult | ImportCounts>> {
  if ('export_url' in input) return handleImport(input, adapter);
  const feed = await handleFeed(input, adapter);
  const { source_key, events_url, events_time_zone, events_invalid } = input;
  if (events_invalid) {
    const recorded = await adapter.syncEvents(source_key, [], 'config:invalid');
    return !feed.ok ? feed : recorded.ok ? err('events_config_invalid') : recorded;
  }
  if (events_url === undefined || events_time_zone === undefined) return feed;
  const events = await syncEvents({ ...input, events_url, events_time_zone }, adapter, now);
  if (!feed.ok) return feed;
  return events.ok ? ok({ ...feed.value, events: events.value }) : events;
}

export const spec: FunctionSpec<
  SyncInput | ImportInput | FeedInput,
  SourceResult | ImportCounts | FeedResult,
  SyncAdapter & EventsAdapter & FeedsAdapter
> = {
  name: 'sync-sources',
  callers: ['cron', 'service'],
  parse: (body) => (isRecord(body) && 'feed_id' in body ? parseFeedRow(body) : parse(body)),
  handle: (input, adapter) =>
    'feed_id' in input ? handleFeedRow(input, adapter) : handleSource(input, adapter),
};
