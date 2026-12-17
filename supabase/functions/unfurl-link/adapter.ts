// Outside calls for unfurl-link: the member's admission RPC, DNS, the page
// fetch, and the server's save RPC.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import { err, ok } from '../_shared/result.ts';
import type { Preview, UnfurlAdapter } from './handler.ts';

type PreviewRow = { title: string | null; image_url: string | null; site_name: string | null };
type TicketRow = PreviewRow & {
  cached: boolean;
  timeout_ms: number;
  max_bytes: number;
  max_redirects: number;
};

export interface UnfurlDeps {
  /** RPCs with the caller's own token, so admit counts against them. */
  member: RpcCall;
  /** RPCs with the service key. */
  service: RpcCall;
  resolveDns(host: string, type: 'A' | 'AAAA', signal: AbortSignal): Promise<string[]>;
  fetch: typeof fetch;
}

const preview = (r: PreviewRow): Preview => ({
  title: r.title,
  imageUrl: r.image_url,
  siteName: r.site_name,
});

export function makeAdapter(deps: UnfurlDeps): UnfurlAdapter {
  return {
    begin: async (url) => {
      const rows = await callRpc<TicketRow[] | null>(deps.member, 'request_link_preview', { url });
      if (!rows.ok) return rows;
      const r = rows.value?.[0];
      if (!r) return err('unknown');
      return ok({
        cached: r.cached ? preview(r) : null,
        limits: { timeoutMs: r.timeout_ms, maxBytes: r.max_bytes, maxRedirects: r.max_redirects },
      });
    },
    // Only "no records" (NotFound) counts as empty. Any other failure refuses,
    // so a broken AAAA lookup can't hide an address; one cut off by the
    // deadline is a timeout.
    resolve: async (host, signal) => {
      const found = await Promise.allSettled([
        deps.resolveDns(host, 'A', signal),
        deps.resolveDns(host, 'AAAA', signal),
      ]);
      const ips: string[] = [];
      for (const f of found) {
        if (f.status === 'fulfilled') ips.push(...f.value);
        else if (signal.aborted) return err('timeout');
        else if ((f.reason as { name?: unknown } | null)?.name !== 'NotFound') {
          return err('unreachable');
        }
      }
      return ok(ips);
    },
    fetchPage: (url, signal) =>
      deps.fetch(url, {
        redirect: 'manual',
        signal,
        headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'KVLinkPreview/1.0' },
      }),
    save: async (url, p) => {
      const rows = await callRpc<PreviewRow[] | null>(deps.service, 'save_link_preview', {
        url,
        page_title: p.title,
        page_image_url: p.imageUrl,
        page_site_name: p.siteName,
      });
      if (!rows.ok) return rows;
      const r = rows.value?.[0];
      return r ? ok(preview(r)) : err('unknown');
    },
  };
}
