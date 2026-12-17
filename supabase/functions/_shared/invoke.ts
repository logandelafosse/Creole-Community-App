// One function calling another of this project as the server (service-role
// bearer), for the dispatcher's routes. Resolves to the called function's
// Result; never throws. Only adapter.ts and index.ts files use it.

import { err, ok, type Result } from './result.ts';

/** Calls `fn` with `body`, giving up after `timeoutMs`. */
export type Invoke = (fn: string, body: unknown, timeoutMs: number) => Promise<Result<unknown>>;

export function functionInvoker(
  supabaseUrl: string,
  serviceKey: string,
  fetchFn: typeof fetch = fetch,
): Invoke {
  const base = supabaseUrl.replace(/\/+$/, '');
  return async (fn, body, timeoutMs) => {
    try {
      const res = await fetchFn(`${base}/functions/v1/${fn}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${serviceKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const reply = (await res.json().catch(() => null)) as {
        ok?: unknown;
        value?: unknown;
        code?: unknown;
      } | null;
      if (res.ok && reply?.ok === true) return ok(reply.value);
      return err(typeof reply?.code === 'string' ? reply.code : `http_${res.status}`);
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
    }
  };
}
