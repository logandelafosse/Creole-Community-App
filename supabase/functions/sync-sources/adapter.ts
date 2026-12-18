// Outside calls for sync-sources: the feed or export fetch, api.sync_source and
// api.import_source.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { EventCounts, EventsAdapter } from './events.ts';
import type { SyncAdapter, SyncCounts } from './handler.ts';
import type { ImportCounts } from './importer.ts';

export interface SyncDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  fetch: typeof fetch;
  log: Logger;
}

const ACCEPT = 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1';

const failure = (e: unknown) => {
  const name = (e as { name?: unknown } | null)?.name;
  return err<string>(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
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

export function makeAdapter(deps: SyncDeps): SyncAdapter {
  return {
    fetchFeed: async (url, { timeoutMs, maxBytes, accept = ACCEPT, httpsOnly = false }) => {
      try {
        const res = await deps.fetch(url, {
          headers: { accept, 'user-agent': 'kv-sync-sources' },
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        // Redirects are followed; an https-only fetch must still end on https.
        if (httpsOnly && !/^https:\/\//i.test(res.url || url)) {
          await res.body?.cancel().catch(() => {});
          return err('not_https');
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          if (res.status === 429 || res.status >= 500) return err('provider_unavailable');
          deps.log('warn', 'feed_refused', { status: res.status });
          return err('provider_refused');
        }
        return await readText(res, maxBytes);
      } catch (e) {
        return failure(e);
      }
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
