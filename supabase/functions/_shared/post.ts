// One POST to an outside service, as a Result. A refusal, an outage or a late answer is a
// code in the log, next to a channel name; never the address, a header or the body.

import type { Logger } from './log.ts';
import { err, ok, type Result } from './result.ts';

export const TIMEOUT_MS = 10_000;

export type Post = (
  channel: string,
  url: string,
  headers: Record<string, string>,
  body: string,
  event?: string,
) => Promise<Result<null>>;

export function makePost(deps: { fetch: typeof fetch; log: Logger }): Post {
  return async (channel, url, headers, body, event = 'alert_not_sent') => {
    let code: string;
    try {
      const res = await deps.fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // The answer's text is not needed, and trouble dropping it is not a failed send.
      await res.body?.cancel().catch(() => {});
      if (res.ok) return ok(null);
      code = `http_${res.status}`;
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      code = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    }
    deps.log('error', event, { channel, code });
    return err(code);
  };
}
