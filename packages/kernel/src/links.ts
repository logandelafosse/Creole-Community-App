// Share links (K61): kernel owns their format. A share link is
// https://<link domain>/<letter>/<id>: p for a post, e for an event, g for a
// group, a for an actor. The app's own scheme takes the same forms
// (<scheme>://p/<id>). parseLink turns either into the app route to open; the
// screen there asks the owning module, which applies visibility.

// A host name: dot-separated labels of letters, digits and inner hyphens.
const HOST =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The link domain: the one place it is set (Decision K62: links.nouzot.app).
 * EXPO_PUBLIC_LINK_DOMAIN can override it, for example with a test domain; set
 * it in the EAS environments (docs/agents/session-facts.md) and the link site
 * (K63) to the same value.
 */
export const LINK_DOMAIN = readLinkDomain(process.env.EXPO_PUBLIC_LINK_DOMAIN);

/**
 * Whether the app offers Share: the one switch for every link sent out of the
 * app. Off until the link site (K63) answers on LINK_DOMAIN and the app claims
 * the domain; turn it on in the PR that adds the claim
 * (docs/integrations.md, "Share links"). Links that arrive open either way.
 */
export const SHARE_LINKS_ON: boolean = false;

/**
 * The configured link domain, lower case, when it is a bare host name; else
 * the default domain, with a warning in development (a scheme, a path or a port
 * there would make every link wrong).
 */
export function readLinkDomain(
  raw: string | undefined,
  isDev: boolean = typeof __DEV__ !== 'undefined' && __DEV__,
): string {
  const domain = (raw ?? '').trim().toLowerCase();
  if (HOST.test(domain)) return domain;
  if (raw !== undefined && isDev)
    console.warn('EXPO_PUBLIC_LINK_DOMAIN is not a bare host name; using links.nouzot.app');
  return 'links.nouzot.app';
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

// A host as a link opens it: lower case, percent-encoded letters read, and every character but
// ASCII letters, digits, dots, hyphens and underscores percent-encoded, so that one which only
// looks like a dot, a slash or another letter shows as what it is. Browsers and phones read the
// encoded form as the same host. An IPv6 address keeps its brackets and colons.
function plainHost(name: string): string | null {
  if (/^\[[\da-f:.]+\]$/i.test(name)) return name.toLowerCase();
  // Half of a character pair has no encoding.
  if (/[\uD800-\uDFFF]/u.test(name)) return null;
  let read = name;
  try {
    read = decodeURIComponent(name);
  } catch {
    // A percent sign that encodes nothing: it is encoded below, and names no site.
  }
  return read
    .toLowerCase()
    .replace(/[^a-z0-9._-]/gu, (c) =>
      encodeURIComponent(c).replace(
        /[!'()*~]/,
        (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    );
}

/**
 * A web link written so that a browser, iOS and Android all open the same site,
 * and that site's name, the host that opens; null when it names none. Left as it
 * was, a link can read two ways: a phone may take https://a.example\@b.example to
 * b.example, and a browser to a.example. A user name before the site is dropped,
 * since https://a.example@b.example goes to b.example.
 */
export function webLink(url: string): { href: string; site: string } | null {
  const [, scheme, authority, rest] = /^(https?):[/\\]*([^/?#\\]+)(\S*)$/i.exec(url) ?? [];
  const host = authority?.slice(authority.lastIndexOf('@') + 1) ?? '';
  const port = /:\d*$/.exec(host)?.[0] ?? '';
  const site = plainHost(host.slice(0, host.length - port.length));
  if (!scheme || !site) return null;
  const path = rest ? `/${rest.replace(/^[/\\]/, '')}` : '';
  return { href: `${scheme}://${site}${port}${path}`, site };
}
