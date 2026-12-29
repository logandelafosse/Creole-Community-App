// Outside calls for sync-sources: the feed or export fetch, api.sync_source,
// api.import_source and api.sync_feed.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { EventCounts, EventsAdapter } from './events.ts';
import type { FeedsAdapter } from './feeds/run.ts';
import { validatorOf } from './fields.ts';
import type { SyncAdapter, SyncCounts } from './handler.ts';
import type { ImportCounts } from './importer.ts';

export interface SyncDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  fetch: typeof fetch;
  log: Logger;
}

const ACCEPT = 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1';
const FEED_AGENT = 'NouzotFeedReader/1.0 (+https://nouzot.app)';

const failure = (e: unknown) => {
  const name = (e as { name?: unknown } | null)?.name;
  return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
};

/** The body as text, read up to maxBytes; in the encoding the XML declares, else UTF-8. */
async function readText(res: Response, maxBytes: number): Promise<Result<string>> {
  const chunks: BlobPart[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return err('too_large');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const label = /^\s*<\?xml[^>]*encoding=["']([\w.:-]+)["']/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return ok(new TextDecoder(label).decode(bytes));
  } catch {
    return ok(new TextDecoder('utf-8').decode(bytes));
  }
}

interface Ask {
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  httpsOnly: boolean;
}

/** What a GET brought: null text for the 304 a conditional one may get. */
type Got = { text: string | null; headers: Headers };

async function get(deps: SyncDeps, url: string, ask: Ask): Promise<Result<Got>> {
  try {
    const res = await deps.fetch(url, {
      headers: ask.headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(ask.timeoutMs),
    });
    const drop = () => res.body?.cancel().catch(() => {});
    // Redirects are followed; an https-only fetch must still end on https.
    if (ask.httpsOnly && !/^https:\/\//i.test(res.url || url)) {
      await drop();
      return err('not_https');
    }
    const conditional = 'if-none-match' in ask.headers || 'if-modified-since' in ask.headers;
    if (res.status === 304 && conditional) return ok({ text: null, headers: res.headers });
    if (!res.ok) {
      await drop();
      if (res.status === 429 || res.status >= 500) return err('provider_unavailable');
      deps.log('warn', 'feed_refused', { status: res.status });
      return err('provider_refused');
    }
    const text = await readText(res, ask.maxBytes);
    return text.ok ? ok({ text: text.value, headers: res.headers }) : text;
  } catch (e) {
    return failure(e);
  }
}

export function makeAdapter(deps: SyncDeps): SyncAdapter {
  return {
    fetchFeed: async (url, { timeoutMs, maxBytes, accept = ACCEPT, httpsOnly = false }) => {
      const headers = { accept, 'user-agent': 'kv-sync-sources' };
      const got = await get(deps, url, { headers, timeoutMs, maxBytes, httpsOnly });
      return got.ok ? ok(got.value.text ?? '') : got;
    },
    sync: async (sourceKey, items, error) => {
      const args = { source_key: sourceKey, items, error };
      const rows = await callRpc<SyncCounts[] | null>(deps.service, 'sync_source', args);
      if (!rows.ok) return rows;
      return ok(rows.value?.[0] ?? { ingested: 0, updated: 0, unchanged: 0, skipped: 0 });
    },
    skipped: (skips) => {
      for (const skip of skips) deps.log('warn', 'item_skipped', { ...skip });
    },
    importSource: async (sourceKey, rows, error) => {
      const args = { source_key: sourceKey, export: rows, error };
      const out = await callRpc<ImportCounts[] | null>(deps.service, 'import_source', args);
      return out.ok ? ok(out.value?.[0] ?? null) : out;
    },
    rowsFailed: (failures) => {
      for (const { list, index, external_id: id, reason } of failures) {
        deps.log('warn', 'row_failed', { list, index, id, reason });
      }
    },
  };
}

/** api.sync_events (K86), and the events left out, logged by index, id and reason. */
export function makeEventsAdapter(deps: SyncDeps): EventsAdapter {
  return {
    syncEvents: async (sourceKey, items, error) => {
      const args = { source_key: sourceKey, items, error };
      const rows = await callRpc<EventCounts[] | null>(deps.service, 'sync_events', args);
      if (!rows.ok) return rows;
      return ok(rows.value?.[0] ?? { synced: 0, past: 0, skipped: 0 });
    },
    eventsSkipped: (skips) => {
      for (const skip of skips) deps.log('warn', 'event_skipped', { ...skip });
    },
  };
}

/** The feed list's pages and api.sync_feed; items left out are logged by feed, index and id. */
export function makeFeedsAdapter(deps: SyncDeps): FeedsAdapter {
  return {
    fetchPage: async ({ url, timeoutMs, maxBytes, etag, lastModified }) => {
      const headers: Record<string, string> = { accept: ACCEPT, 'user-agent': FEED_AGENT };
      if (etag !== undefined) headers['if-none-match'] = etag;
      if (lastModified !== undefined) headers['if-modified-since'] = lastModified;
      const got = await get(deps, url, { headers, timeoutMs, maxBytes, httpsOnly: true });
      if (!got.ok) return got;
      const validators = {
        etag: validatorOf(got.value.headers.get('etag')),
        last_modified: validatorOf(got.value.headers.get('last-modified')),
      };
      const { text } = got.value;
      return ok(text === null ? { not_modified: true, ...validators } : { text, ...validators });
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    syncFeed: async (feedId, outcome) => {
      const { items, error = null, etag = null, last_modified = null } = outcome;
      const not_modified = outcome.not_modified ?? false;
      const args = { feed_id: feedId, items, error, etag, last_modified, not_modified };
      const rows = await callRpc<SyncCounts[] | null>(deps.service, 'sync_feed', args);
      if (!rows.ok) return rows;
      return ok(rows.value?.[0] ?? { ingested: 0, updated: 0, unchanged: 0, skipped: 0 });
    },
    feedSkipped: (feedId, skips) => {
      for (const skip of skips) deps.log('warn', 'item_skipped', { feed_id: feedId, ...skip });
    },
    notFollowed: (feedId, page, reason) => {
      deps.log('warn', 'feed_not_followed', { feed_id: feedId, page, reason });
    },
  };
}
