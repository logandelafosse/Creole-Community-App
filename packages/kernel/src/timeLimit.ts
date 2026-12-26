// How long one request may take. Without a limit a request on a weak
// connection can hang for good, with its screen waiting. One that runs out of
// time ends as an AbortError, which every caller already reads as `timeout`
// ("This is taking too long. Please try again."). Realtime uses a socket, not
// fetch, and has no limit here.
export const TIME_LIMITS_MS = {
  /** Reads, and writes that can be sent again. */
  request: 30_000,
  /** Files, and calls that would add a second thing if sent again (ADDS below). */
  slow: 120_000,
} as const;

// Calls that add something each time they run. With a `key` the database
// answers a repeat with the first result; without one (a call that takes none,
// or a database from before migration 0150) giving up early would only make
// second copies more likely.
const ADDS = new Set([
  'act',
  'add_comment',
  'create_event',
  'create_group',
  'create_group_chat',
  'create_invite_codes',
  'create_post',
  'publish_rules',
  'send',
]);

const RPC = /\/rest\/v1\/rpc\/([a-z_]+)$/;
const FILE = /\/storage\/v1\/object\/(?!sign\/)/;

function hasKey(body: unknown): boolean {
  try {
    return typeof body === 'string' && typeof JSON.parse(body)?.key === 'string';
  } catch {
    return false;
  }
}

/** The limit for a request, from its address and what it sends. */
export function limitFor(url: string, init?: RequestInit): number {
  const path = url.split('?')[0] ?? '';
  const name = RPC.exec(path)?.[1];
  const slow = name ? ADDS.has(name) && !hasKey(init?.body) : FILE.test(path);
  return slow ? TIME_LIMITS_MS.slow : TIME_LIMITS_MS.request;
}

const NO_BODY = new Set([204, 205, 304]);

/** The answer with its text already read, so a body that stops halfway is inside the limit too. */
async function whole(res: Response): Promise<Response> {
  const body = NO_BODY.has(res.status) ? null : await res.text();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

const aborted = () =>
  Object.assign(new Error('The request took too long or was stopped.'), { name: 'AbortError' });

/**
 * A lost connection as a TypeError, which is what the web's fetch throws and
 * errorCode reads as `network`. Expo's fetch throws a plain Error on phones.
 */
function asFailure(thrown: unknown): unknown {
  if (!(thrown instanceof Error) || thrown.name !== 'Error') return thrown;
  return Object.assign(new TypeError(thrown.message), { cause: thrown });
}

/**
 * fetch with a time limit. The caller is answered first and the request
 * stopped after, so what the stopped request still does (on Android it fails a
 * moment later) reaches nobody. A caller's own signal stops it as before.
 */
export function fetchWithLimit(base: typeof fetch): typeof fetch {
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      const request = new AbortController();
      const signal = init?.signal;
      const stop = () => {
        reject(aborted());
        request.abort();
      };
      const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
      const timer = setTimeout(stop, limitFor(url, init));
      const exchange = async () => whole(await base(input, { ...init, signal: request.signal }));
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop);
      exchange()
        .then(resolve, (thrown) => reject(asFailure(thrown)))
        .finally(() => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', stop);
        });
    });
}
