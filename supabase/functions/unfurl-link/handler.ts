// unfurl-link: the title, image and site name of a link in a post.
// A member calls it with one link. The database admits the call (rate limit)
// and answers from its cache when it can. Otherwise this fetches the page,
// refusing any link whose host is or resolves to a private, local or cloud
// metadata address (checked again after every redirect), and gives up on a
// slow or oversized page. It ends by storing what it found with
// save_link_preview. Page text is untrusted: only short plain strings leave here.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface Preview {
  title: string | null;
  imageUrl: string | null;
  siteName: string | null;
}

export interface Limits {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
}

/** What the database says before a fetch: a fresh cached preview, or null, and the limits. */
export interface Ticket {
  cached: Preview | null;
  limits: Limits;
}

export interface UnfurlAdapter {
  /** As the member: admit('unfurl'), then the cached preview and the fetch limits. */
  begin(url: string): Promise<Result<Ticket>>;
  /** Every A and AAAA address of a host name. */
  resolve(host: string, signal: AbortSignal): Promise<Result<string[]>>;
  /** One request, never following redirects. */
  fetchPage(url: string, signal: AbortSignal): Promise<Response>;
  /** As the server: store the preview, cleaned again by the database. */
  save(url: string, preview: Preview): Promise<Result<Preview>>;
}

export type Input = { url: string };
/** `url` is the link as the function reads it (normalizeUrl), with its #part kept, for the post. */
export type Output = { preview: Preview; cached: boolean; url: string };

export function parse(body: unknown): Result<Input> {
  const url = (body as { url?: unknown } | null)?.url;
  return typeof url === 'string' && url.length <= 2048 ? ok({ url }) : err('invalid');
}

// Addresses ---------------------------------------------------------------------------

function v4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  const octets = m?.slice(1).map(Number);
  return octets && octets.every((o) => o <= 255) ? octets : null;
}

// Loopback, private (RFC 1918), CGNAT, link-local (cloud metadata), reserved,
// documentation, benchmarking, multicast and broadcast.
const V4_BLOCKED = (
  '0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 ' +
  '192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 ' +
  '224.0.0.0/3'
)
  .split(' ')
  .map((cidr): [number, number] => {
    const [base, bits] = cidr.split('/');
    return [toInt(v4(base ?? '') ?? []), Number(bits)];
  });

function toInt(o: number[]): number {
  return (((o[0] ?? 0) << 24) | ((o[1] ?? 0) << 16) | ((o[2] ?? 0) << 8) | (o[3] ?? 0)) >>> 0;
}

function publicV4(o: number[]): boolean {
  const n = toInt(o);
  return !V4_BLOCKED.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
}

/** Eight 16-bit groups, or null. Zone ids (fe80::1%eth0) are refused. */
function v6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const o = v4(dotted[2] ?? '');
    if (!o) return null;
    s = `${dotted[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : head.length !== 8) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => parseInt(g, 16)) : null;
}

function publicV6(g: number[]): boolean {
  const embedded = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // IPv4-mapped (::ffff:a.b.c.d), NAT64 (64:ff9b::a.b.c.d) and 6to4 carry an IPv4 address.
  if (zeros(0, 5) && g[5] === 0xffff) return publicV4(embedded(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return publicV4(embedded(g[6]!, g[7]!));
  if (g[0] === 0x2002) return publicV4(embedded(g[1]!, g[2]!));
  // Global unicast only: no loopback, unspecified, unique-local, link-local or
  // multicast; no Teredo or documentation prefixes.
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  return !(g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8));
}

/** Whether an IP address is on the public internet. Anything unparsable is not. */
export function isPublicIp(ip: string): boolean {
  const four = v4(ip);
  if (four) return publicV4(four);
  const six = v6(ip);
  return six ? publicV6(six) : false;
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|lan|home\.arpa|localdomain)$/;

/** A web link on a default port with no credentials, without its fragment. */
export function normalizeUrl(raw: string): Result<string> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return err('invalid_url');
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.port || u.username || u.password) {
    return err('invalid_url');
  }
  u.hash = '';
  return u.href.length <= 2048 ? ok(u.href) : err('invalid_url');
}

function hostOf(u: URL): string {
  return u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * The checks that need no DNS: an IP literal must be public; local and
 * single-label names are refused. Null for a name that must be resolved.
 */
function checkWithoutDns(host: string): boolean | null {
  if (v4(host) || host.includes(':')) return isPublicIp(host);
  if (!host.includes('.') || LOCAL_NAME.test(host)) return false;
  return null;
}

/** The host's addresses must all be public. IP literals are checked without DNS. */
async function checkHost(
  url: string,
  adapter: UnfurlAdapter,
  signal: AbortSignal,
): Promise<Result<null>> {
  const host = hostOf(new URL(url));
  const known = checkWithoutDns(host);
  if (known !== null) return known ? ok(null) : err('blocked_address');
  const ips = await abortable(adapter.resolve(host, signal), signal);
  if (!ips.ok) return ips;
  if (ips.value.length === 0) return err('unreachable');
  return ips.value.every(isPublicIp) ? ok(null) : err('blocked_address');
}

// Fetching ----------------------------------------------------------------------------

class Timeout extends Error {}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Timeout());
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function readCapped(res: Response, max: number, signal: AbortSignal) {
  if (Number(res.headers.get('content-length') ?? 0) > max) return err<Uint8Array>('too_large');
  if (!res.body) return ok(new Uint8Array());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      size += value.length;
      if (size > max) return err<Uint8Array>('too_large');
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return ok(all);
}

function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

async function fetchPage(
  start: string,
  limits: Limits,
  adapter: UnfurlAdapter,
  signal: AbortSignal,
): Promise<Result<{ html: string; url: string }>> {
  let url = start;
  for (let hop = 0; ; hop++) {
    const safe = await checkHost(url, adapter, signal);
    if (!safe.ok) return safe;
    const res = await abortable(adapter.fetchPage(url, signal), signal);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      if (hop >= limits.maxRedirects) return err('too_many_redirects');
      const next = normalizeUrl(new URL(location, url).href);
      if (!next.ok) return next;
      url = next.value;
      continue;
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^\s*(text\/html|application\/xhtml\+xml)/i.test(type)) {
      await res.body?.cancel();
      return err(res.ok ? 'not_html' : 'unreachable');
    }
    const body = await readCapped(res, limits.maxBytes, signal);
    return body.ok ? ok({ html: decode(body.value, type), url }) : body;
  }
}

// Reading the page --------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? whole;
    const code =
      name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** One short plain line: entities decoded, tags and control characters removed. */
function plain(raw: string | undefined, cap: number): string | null {
  if (raw === undefined) return null;
  const text = decodeEntities(raw)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim();
  return text ? [...text].slice(0, cap).join('').trim() : null;
}

/** An https image on a host that passes the same checks as a page (without DNS), or null. */
function imageLink(raw: string | undefined, base: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 2048) return null;
    return checkWithoutDns(hostOf(u)) === false ? null : u.href;
  } catch {
    return null;
  }
}

const HEAD_LIMIT = 64 * 1024;
const NAME_CHAR = /[\w:-]/;

/**
 * A tag's attributes, read in one pass. `from` is just past the tag name; the
 * tag is closed at `to` (its `>`).
 */
function attributes(src: string, from: number, to: number): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let i = from;
  while (i < to) {
    if (!NAME_CHAR.test(src[i]!)) {
      i++;
      continue;
    }
    const start = i;
    while (i < to && NAME_CHAR.test(src[i]!)) i++;
    const name = src.slice(start, i).toLowerCase();
    while (i < to && /\s/.test(src[i]!)) i++;
    if (src[i] !== '=') continue;
    i++;
    while (i < to && /\s/.test(src[i]!)) i++;
    let value: string;
    const quote = src[i];
    if (quote === '"' || quote === "'") {
      const end = src.indexOf(quote, i + 1);
      if (end === -1 || end > to) break;
      value = src.slice(i + 1, end);
      i = end + 1;
    } else {
      const start2 = i;
      while (i < to && !/[\s"'>]/.test(src[i]!)) i++;
      value = src.slice(start2, i);
    }
    if (out[name] === undefined) out[name] = value;
  }
  return out;
}

/** Where a tag that starts at `from` ends (its `>`, outside quotes), or -1 if it never closes. */
function tagEnd(src: string, from: number): number {
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === '>') return i;
    if (c === '"' || c === "'") {
      i = src.indexOf(c, i + 1);
      if (i === -1) return -1;
    }
  }
  return -1;
}

/** Whether a tag name ends at `at` (so `<meta` is not `<metadata`). */
const nameEnds = (src: string, at: number) => at >= src.length || /[\s/>]/.test(src[at]!);

/**
 * The page's <meta> tags and first <title>, read from the head or the first
 * 64 KB, whichever is smaller, in one forward pass. Reading stops at the first
 * tag that never closes, so a hostile page costs linear time.
 */
function readHead(html: string): { meta: Map<string, string>; title: string | undefined } {
  let src = html.slice(0, HEAD_LIMIT);
  // ASCII-only lowering keeps every index the same as in src.
  let lower = src.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  const headEnd = lower.indexOf('</head');
  if (headEnd !== -1) {
    src = src.slice(0, headEnd);
    lower = lower.slice(0, headEnd);
  }
  const meta = new Map<string, string>();
  let title: string | undefined;
  // The next <meta and <title at or after `at`, found again only once passed.
  let m = lower.indexOf('<meta');
  let t = lower.indexOf('<title');
  for (let at = 0; ;) {
    if (m !== -1 && m < at) m = lower.indexOf('<meta', at);
    if (t !== -1 && t < at) t = title === undefined ? lower.indexOf('<title', at) : -1;
    if (m === -1 && t === -1) break;
    if (m !== -1 && (t === -1 || m < t)) {
      if (!nameEnds(lower, m + 5)) {
        at = m + 5;
        continue;
      }
      const end = tagEnd(src, m + 5);
      if (end === -1) break;
      const a = attributes(src, m + 5, end);
      const key = (a.property ?? a.name ?? '').toLowerCase();
      if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content);
      at = end + 1;
    } else {
      if (!nameEnds(lower, t + 6)) {
        at = t + 6;
        continue;
      }
      const open = lower.indexOf('>', t + 6);
      const close = open === -1 ? -1 : lower.indexOf('</title', open + 1);
      if (close === -1) break;
      title = src.slice(open + 1, close);
      at = close + 7;
    }
  }
  return { meta, title };
}

/** Open Graph and Twitter tags first, then the page's <title> and host name. */
export function extractPreview(html: string, pageUrl: string): Preview {
  const { meta, title } = readHead(html);
  return {
    title: plain(meta.get('og:title') ?? meta.get('twitter:title') ?? title, 300),
    imageUrl: imageLink(meta.get('og:image') ?? meta.get('twitter:image'), pageUrl),
    siteName:
      plain(meta.get('og:site_name'), 100) ?? new URL(pageUrl).hostname.replace(/^www\./, ''),
  };
}

// The function ------------------------------------------------------------------------

export async function handle(input: Input, adapter: UnfurlAdapter): Promise<Result<Output>> {
  const target = normalizeUrl(input.url);
  if (!target.ok) return target;
  const ticket = await adapter.begin(target.value);
  if (!ticket.ok) return ticket;
  const url = target.value + new URL(input.url).hash;
  if (ticket.value.cached) return ok({ preview: ticket.value.cached, cached: true, url });

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ticket.value.limits.timeoutMs);
  let page: Result<{ html: string; url: string }>;
  try {
    page = await fetchPage(target.value, ticket.value.limits, adapter, stop.signal);
  } catch (e) {
    page = err(e instanceof Timeout || stop.signal.aborted ? 'timeout' : 'unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (!page.ok) return page;

  const saved = await adapter.save(target.value, extractPreview(page.value.html, page.value.url));
  return saved.ok ? ok({ preview: saved.value, cached: false, url }) : saved;
}

export const spec: FunctionSpec<Input, Output, UnfurlAdapter> = {
  name: 'unfurl-link',
  callers: ['member'],
  web: true,
  parse,
  handle: (input, adapter) => handle(input, adapter),
};
