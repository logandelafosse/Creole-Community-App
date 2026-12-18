// Share links (K61): kernel owns their format. A share link is
// https://<link domain>/<letter>/<id>: p for a post, e for an event, g for a
// group, a for an actor. The app's own scheme takes the same forms
// (<scheme>://p/<id>). parseLink turns either into the app route to open; the
// screen there asks the owning module, which applies visibility.

// A host name: dot-separated labels of letters, digits and inner hyphens.
const HOST =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The link domain: the one place it is set (Decision K62). The owner picks the
 * real domain; until then this is a reserved placeholder name. Set
 * EXPO_PUBLIC_LINK_DOMAIN in the EAS environments (docs/agents/session-facts.md)
 * and the link site (K63) to the same value.
 */
export const LINK_DOMAIN = readLinkDomain(process.env.EXPO_PUBLIC_LINK_DOMAIN);

/**
 * The configured link domain, lower case, when it is a bare host name; else
 * the placeholder, with a warning in development (a scheme, a path or a port
 * there would make every link wrong).
 */
export function readLinkDomain(
  raw: string | undefined,
  isDev: boolean = typeof __DEV__ !== 'undefined' && __DEV__,
): string {
  const domain = (raw ?? '').trim().toLowerCase();
  if (HOST.test(domain)) return domain;
  if (raw !== undefined && isDev)
    console.warn('EXPO_PUBLIC_LINK_DOMAIN is not a bare host name; using the placeholder');
  return 'links.example.com';
}

export type LinkKind = 'post' | 'event' | 'group' | 'actor';

/** Where a link leads: the thing it names and the app route that shows it. */
export type LinkRoute = { kind: LinkKind; id: string; path: string };

const LETTER: Record<LinkKind, string> = { post: 'p', event: 'e', group: 'g', actor: 'a' };
// No prototype: a letter such as "constructor" must not find a kind.
const KIND: Record<string, LinkKind | undefined> = Object.assign(Object.create(null), {
  p: 'post',
  e: 'event',
  g: 'group',
  a: 'actor',
});
const ROUTE: Record<LinkKind, string> = {
  post: '/post',
  event: '/event',
  group: '/group',
  actor: '/actor',
};

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Scheme, then the part before the path, the path, and an optional query or fragment.
const URL_PARTS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?(?:[?#].*)?$/i;

const isKind = (v: string): v is LinkKind => Object.hasOwn(LETTER, v);

/** The https link to share for a post, event, group or actor. */
export function buildShareLink(kind: LinkKind, id: string): string {
  if (!isKind(kind) || !ID.test(id)) throw new Error('buildShareLink: unknown kind or bad id');
  return `https://${LINK_DOMAIN}/${LETTER[kind]}/${id.toLowerCase()}`;
}

function route(segments: string[]): LinkRoute | null {
  const [letter, id, ...rest] = segments;
  // One trailing slash is fine; any other extra path is not ours.
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== '')) return null;
  const kind = letter ? KIND[letter] : undefined;
  if (!kind || !id || !ID.test(id)) return null;
  const lower = id.toLowerCase();
  return { kind, id: lower, path: `${ROUTE[kind]}/${lower}` };
}

/**
 * The route a share link, or an app-scheme link, leads to; null for anything
 * else: another host, http, a port or credentials, a bad id, an extra path.
 * A query or fragment (such as a social app's tracking tag) is ignored.
 * `appScheme` is this build's own scheme, when it has one.
 */
export function parseLink(url: string, appScheme?: string | null): LinkRoute | null {
  const m = URL_PARTS.exec(url.trim());
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  const authority = m[2]!.toLowerCase();
  const path = m[3] ?? '';
  if (scheme === 'https') {
    if (authority !== LINK_DOMAIN) return null;
    return route(path.split('/').slice(1));
  }
  if (!appScheme || scheme !== appScheme.toLowerCase()) return null;
  // <scheme>://p/<id> puts the letter where a host would be; <scheme>:///p/<id> does not.
  return authority
    ? route([authority, ...path.split('/').slice(1)])
    : route(path.split('/').slice(1));
}

/** How a share ended: the share sheet sent it, the link was copied, or it was closed. */
export type ShareOutcome = 'shared' | 'copied' | 'dismissed';

type WebShare = {
  share?: (data: { url: string }) => Promise<void>;
  clipboard?: { writeText?: (text: string) => Promise<void> };
};

/**
 * Shares a link on the web: the browser's share sheet where it has one, else
 * the link is copied. Throws when the browser can do neither.
 */
export async function shareOnWeb(
  url: string,
  nav: WebShare | undefined = (globalThis as { navigator?: WebShare }).navigator,
): Promise<ShareOutcome> {
  if (nav?.share) {
    try {
      await nav.share({ url });
      return 'shared';
    } catch (e) {
      // Closing the sheet rejects with AbortError; anything else falls back to copying.
      if (e instanceof Error && e.name === 'AbortError') return 'dismissed';
    }
  }
  if (!nav?.clipboard?.writeText) throw new Error('shareOnWeb: no share or clipboard');
  await nav.clipboard.writeText(url);
  return 'copied';
}
