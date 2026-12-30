// The RSS 2.0 reader: each item's metadata, never the body.

import { err, ok, type Result } from '../../_shared/result.ts';
import { isLink } from '../fields.ts';

/** One article as sources.ingest_articles reads it. Absent keys are unknown. */
export interface ArticleItem {
  external_id: string;
  headline: string;
  teaser?: string;
  author?: string;
  published_at?: string;
  image_url?: string;
  /** A section name of the source, as written in its config. */
  section?: string;
  url: string;
}

/** An item left out: its position in the feed, its id if it had one, and why. */
export interface Skip {
  index: number;
  id?: string;
  reason: 'no_id' | 'no_title' | 'no_link';
}

export const TEASER_MAX = 300;
export const MAX_ITEMS = 200;

// XML ---------------------------------------------------------------------------------------

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// Decoded in headlines and teasers, on top of XML's own: HTML's common names.
const HTML_ENTITIES: Record<string, string> = { ...XML_ENTITIES, nbsp: '\u00a0', hellip: '\u2026' };

/** One pass, so `&amp;lt;` becomes `&lt;`, never `<`. Unknown names stay as written. */
function decode(text: string, names: Record<string, string>): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (whole, ref: string) => {
    if (ref[0] !== '#') return names[ref] ?? whole;
    const n =
      ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n)
      : whole;
  });
}

// The readers below go forward only: each looks for a closing mark once and stops when there
// is none, so the time to read a badly formed feed grows with its size and no faster.

/** Every `open...close` replaced by what `swap` makes of the text between. */
function swapSpans(s: string, open: string, close: string, swap: (inner: string) => string) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = s.indexOf(open, at);
    const end = start === -1 ? -1 : s.indexOf(close, start + open.length);
    if (end === -1) return out + s.slice(at);
    out += s.slice(at, start) + swap(s.slice(start + open.length, end));
    at = end + close.length;
  }
}

/** CDATA swapped for markers (its markup can't end an element), comments removed. */
function mask(xml: string): { body: string; cdata: string[] } {
  const cdata: string[] = [];
  // jsonb refuses U+0000, which would fail the whole RPC; the other two are the markers.
  const clean = xml.replaceAll('\u0000', '').replace(/[\ue000\ue001]/g, '');
  const marked = swapSpans(
    clean,
    '<![CDATA[',
    ']]>',
    (raw) => `\ue000${cdata.push(raw) - 1}\ue001`,
  );
  return { body: swapSpans(marked, '<!--', '-->', () => ''), cdata };
}

function text(masked: string, cdata: string[]): string {
  return masked
    .split(/\ue000(\d+)\ue001/)
    .map((part, i) => (i % 2 === 1 ? (cdata[Number(part)] ?? '') : decode(part, XML_ENTITIES)))
    .join('');
}

/** Where the next match of a global pattern starts and ends, from `at` on. */
function find(re: RegExp, s: string, at: number): { start: number; end: number } | undefined {
  re.lastIndex = at;
  const m = re.exec(s);
  return m ? { start: m.index, end: re.lastIndex } : undefined;
}

/** The inner text of the first `max` `<name>` children, in order. */
function children(body: string, name: string, max = Infinity): string[] {
  const open = new RegExp(`<${name}(?=[\\s>])`, 'g');
  const close = new RegExp(`</${name}\\s*>`, 'g');
  const found: string[] = [];
  for (let at = 0; found.length < max;) {
    const tag = find(open, body, at);
    const inner = tag ? body.indexOf('>', tag.end) + 1 : 0;
    const end = inner > 0 ? find(close, body, inner) : undefined;
    if (end === undefined) break;
    found.push(body.slice(inner, end.start));
    at = end.end;
  }
  return found;
}

/** The attributes of every `<name ...>` tag, open or self-closing. */
function tags(body: string, name: string): Array<Record<string, string>> {
  const open = new RegExp(`<${name}(?=\\s|/?>)`, 'g');
  const found: Array<Record<string, string>> = [];
  for (let at = 0; ;) {
    const tag = find(open, body, at);
    const end = tag ? body.indexOf('>', tag.end) : -1;
    if (tag === undefined || end === -1) return found;
    const attrs: Record<string, string> = {};
    // The lookbehind starts a name only at its first letter, not again at each later one.
    const pairs = /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const a of body.slice(tag.end, end).matchAll(pairs)) {
      attrs[(a[1] ?? '').toLowerCase()] = decode(a[2] ?? a[3] ?? '', XML_ENTITIES);
    }
    found.push(attrs);
    at = end + 1;
  }
}

const isImage = (s: string | undefined): s is string => isLink(s) && /^https:/i.test(s);

// Items ---------------------------------------------------------------------------------

/** Every closed `<script>` and `<style>` with what it holds, swapped for a space. */
function withoutCode(html: string): string {
  const open = /<(script|style)\b/gi;
  const close: Record<string, RegExp> = {
    script: /<\/script\s*>/gi,
    style: /<\/style\s*>/gi,
  };
  let out = '';
  let at = 0;
  for (let tag = open.exec(html); tag; tag = open.exec(html)) {
    const name = (tag[1] ?? '').toLowerCase();
    const end = close[name] && find(close[name], html, open.lastIndex);
    if (!end) {
      delete close[name]; // None is left for a later tag of this name either.
      continue;
    }
    out += `${html.slice(at, tag.index)} `;
    at = open.lastIndex = end.end;
  }
  return out + html.slice(at);
}

/** Plain text of an HTML description, cut on a word to TEASER_MAX characters. */
export function teaserOf(html: string): string | undefined {
  const text = withoutCode(html);
  // No tag ends after the last `>`, so nothing after it is looked at for one.
  const tagged = text.lastIndexOf('>') + 1;
  const plain = decode(
    text.slice(0, tagged).replace(/<[^>]*>/g, ' ') + text.slice(tagged),
    HTML_ENTITIES,
  )
    .replace(/\s+/g, ' ')
    .trim();
  if (plain === '') return undefined;
  const chars = Array.from(plain);
  if (chars.length <= TEASER_MAX) return plain;
  const cut = chars.slice(0, TEASER_MAX - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > TEASER_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
}

function imageOf(body: string, description: string): string | undefined {
  for (const media of tags(body, 'media:content')) {
    const kind = media.medium ?? media.type ?? 'image';
    if (/^image/i.test(kind) && isImage(media.url)) return media.url;
  }
  for (const enclosure of tags(body, 'enclosure')) {
    if (/^image\//i.test(enclosure.type ?? '') && isImage(enclosure.url)) return enclosure.url;
  }
  const img = tags(description, 'img')[0]?.src;
  return isImage(img) ? img : undefined;
}

type Left = Omit<Skip, 'index'>;

function itemOf(
  body: string,
  cdata: string[],
  sections: Record<string, string>,
): ArticleItem | Left {
  const first = (name: string) => {
    const raw = children(body, name, 1)[0];
    const value = raw === undefined ? '' : text(raw, cdata).trim();
    return value === '' ? undefined : value;
  };
  const link = first('link');
  const guid = first('guid');
  const id = guid ?? link;
  if (id === undefined || id.length > 500) return { reason: 'no_id' };
  // A publisher's title can hold HTML's own names, as Squarespace's do (`&nbsp;` at the end).
  const headline = decode(first('title') ?? '', HTML_ENTITIES).trim();
  if (headline === '') return { id, reason: 'no_title' };
  const url = isLink(link) ? link : isLink(guid) ? guid : undefined;
  if (url === undefined) return { id, reason: 'no_link' };

  const description = first('description') ?? '';
  const date = Date.parse(first('pubDate') ?? '');
  // The first category that is one of the source's sections, compared as Unicode NFC.
  const names = new Map(Object.keys(sections).map((n) => [n.normalize('NFC'), n]));
  const section = children(body, 'category')
    .map((c) => names.get(text(c, cdata).trim().normalize('NFC')))
    .find((n) => n !== undefined);

  const item = {
    external_id: id,
    headline,
    teaser: teaserOf(description),
    author: first('dc:creator') ?? first('author'),
    published_at: Number.isNaN(date) ? undefined : new Date(date).toISOString(),
    image_url: imageOf(body, description),
    section,
    url,
  };
  // Unknown keys are left out, not sent as null.
  return Object.fromEntries(
    Object.entries(item).filter(([, v]) => v !== undefined),
  ) as unknown as ArticleItem;
}

/** RSS 2.0 items; err('not_rss') when the text is not an RSS feed. */
export function parseFeed(
  xml: string,
  sections: Record<string, string>,
): Result<{ items: ArticleItem[]; skips: Skip[] }> {
  const { body, cdata } = mask(xml);
  const channel = children(body, 'channel', 1)[0];
  if (!/<rss[\s>]/.test(body) || channel === undefined) return err('not_rss');
  const items: ArticleItem[] = [];
  const skips: Skip[] = [];
  for (const [index, itemBody] of children(channel, 'item', MAX_ITEMS).entries()) {
    const item = itemOf(itemBody, cdata, sections);
    if ('reason' in item) skips.push({ index, ...item });
    else items.push(item);
  }
  return ok({ items, skips });
}

// The adapter ---------------------------------------------------------------------------

/** One article as api.sync_feed reads it. The feed's row holds its language and section. */
export type FeedItem = Omit<ArticleItem, 'section'> & { slug?: string };

export interface FeedAdapter {
  /** Whether older items are read with `offset`, a page at a time. */
  paged: boolean;
  /** A page's items, exactly as written, and those left out; err('not_rss'). */
  read(xml: string): Result<{ items: FeedItem[]; skips: Skip[] }>;
}

/** The link's last path part, percent-decoded, NFC and in lower case: a story's address is
 *  the same in each language's feed up to there. A slash, a control character (jsonb refuses
 *  U+0000) or whitespace stays percent-encoded. */
export function slugOf(link: string): string | undefined {
  if (!URL.canParse(link)) return undefined;
  const last = new URL(link).pathname.split('/').findLast((part) => part !== '');
  if (last === undefined) return undefined;
  let slug = last;
  try {
    slug = decodeURIComponent(last).replace(/[/\s\p{Cc}]/gu, encodeURIComponent);
  } catch {
    // Not valid percent-encoding: kept as written.
  }
  return slug.toLowerCase().normalize('NFC');
}

export const rss: FeedAdapter = {
  paged: false,
  read: (xml) => {
    const parsed = parseFeed(xml, {});
    if (!parsed.ok) return parsed;
    const items = parsed.value.items.map((item) => {
      const slug = slugOf(item.url);
      return slug === undefined ? item : { ...item, slug };
    });
    return ok({ items, skips: parsed.value.skips });
  },
};
