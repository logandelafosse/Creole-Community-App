// Browser calls. A browser lets the web app read a function's answer only when the answer
// names the web app's origin, and asks first with an OPTIONS request. Functions the web app
// calls set `web: true` in their spec; the origins come from the KV_WEB_ORIGINS function
// setting, for example `https://app.example.com,http://localhost:8081`. Unset, or for any
// other function, OPTIONS is refused and no header is sent. Phones send no Origin and need
// none of this. It is not a caller check: spec.callers is, for browsers too.

/** The headers supabase-js sends. */
const HEADERS = 'authorization, apikey, content-type, x-client-info, x-retry-count';

/**
 * The origins in the setting, separated by commas. Each is one exact https origin (http only
 * on this machine); anything else, a wildcard included, is left out.
 */
export function webOrigins(setting: string | undefined): string[] {
  return (setting ?? '').split(',').flatMap((entry) => {
    const text = entry.trim().replace(/\/$/, '');
    if (!URL.canParse(text)) return [];
    const { origin, protocol, hostname } = new URL(text);
    const local = protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(hostname);
    // Compared as written, so an address with a path, a user name or a `*` is not taken.
    return text === origin && !text.includes('*') && (protocol === 'https:' || local)
      ? [origin]
      : [];
  });
}

/** The headers for an answer to this request, and whether the browser may read it. */
export function corsFor(
  req: Request,
  origins: readonly string[],
): { allowed: boolean; headers: Record<string, string> } {
  if (origins.length === 0) return { allowed: false, headers: {} };
  const origin = req.headers.get('origin');
  if (origin === null || !origins.includes(origin)) {
    return { allowed: false, headers: { vary: 'Origin' } };
  }
  return { allowed: true, headers: { 'access-control-allow-origin': origin, vary: 'Origin' } };
}

/** The answer to a browser that asks before it calls. */
export function preflight(headers: Record<string, string>, methods: readonly string[]): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...headers,
      'access-control-allow-headers': HEADERS,
      'access-control-allow-methods': methods.join(', '),
      'access-control-max-age': '3600',
    },
  });
}
