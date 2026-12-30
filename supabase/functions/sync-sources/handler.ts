// sync-sources: reads what a publisher prints elsewhere and hands it to the database, which does
// the rest. A request is one of three runs, each recorded by one RPC with the items or the error
// code:
// * a feed_id: one news feed of sources.feeds (feeds/run.ts);
// * an export_url: an import (K78, importer.ts);
// * an events_url: a source's iCalendar feed (K86, events.ts).

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';
import {
  type EventsAdapter,
  type EventsInput,
  type EventsResult,
  parseEvents,
  syncEvents,
} from './events.ts';
import {
  type FeedInput,
  type FeedResult,
  type FeedsAdapter,
  handleFeedRow,
  parseFeedRow,
} from './feeds/run.ts';
import { clamp, isHttps, isRecord } from './fields.ts';
import {
  type ImportAdapter,
  type ImportCounts,
  type ImportInput,
  parseExport,
} from './importer.ts';

export interface SyncAdapter extends ImportAdapter {
  /** An export's or a calendar's text. Never throws: timeout, network, provider_*, too_large;
   *  not_https when a redirect left https. */
  fetchText(
    url: string,
    limits: { timeoutMs: number; maxBytes: number; accept: string },
  ): Promise<Result<string>>;
}

const isKey = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(v);

export function parse(body: unknown): Result<FeedInput | ImportInput | EventsInput> {
  if (!isRecord(body)) return err('invalid');
  if ('feed_id' in body) return parseFeedRow(body);
  const { source_key, export_url } = body;
  if (!isKey(source_key)) return err('invalid');
  if (export_url === undefined) return parseEvents(source_key, body);
  // The export carries contact details, so it is only fetched over https.
  if (typeof export_url !== 'string' || !isHttps(export_url)) return err('invalid');
  const timeout_ms = clamp(body.timeout_ms, 1000, 60000, 15000);
  const max_bytes = clamp(body.max_bytes, 1000, 10_000_000, 10_000_000);
  return ok({ source_key, export_url, timeout_ms, max_bytes });
}

const JSON_ACCEPT = 'application/json, */*;q=0.1';

/** An import run: fetch the export, send its rows, log the rows the database refused. */
export async function handleImport(
  input: ImportInput,
  adapter: SyncAdapter,
): Promise<Result<ImportCounts>> {
  const { timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  const limits = { timeoutMs, maxBytes, accept: JSON_ACCEPT };
  const key = input.source_key;
  const doc = await adapter.fetchText(input.export_url, limits);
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

export const spec: FunctionSpec<
  FeedInput | ImportInput | EventsInput,
  FeedResult | ImportCounts | EventsResult,
  SyncAdapter & EventsAdapter & FeedsAdapter
> = {
  name: 'sync-sources',
  callers: ['cron', 'service'],
  parse,
  handle: (input, adapter) => {
    if ('feed_id' in input) return handleFeedRow(input, adapter);
    if ('export_url' in input) return handleImport(input, adapter);
    return syncEvents(input, adapter, Date.now());
  },
};
