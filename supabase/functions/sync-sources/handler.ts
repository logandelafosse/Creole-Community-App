// sync-sources (K75): sources.sync_tick() posts one due source (sources.sync_request).
// A run fetches the RSS 2.0 feed, reads each item's metadata (never the body) and calls
// api.sync_source once, with the items or the error code. The database does the rest.
// A request with an export_url instead is an import run (K78, importer.ts).
// For a source with an events_url, its iCalendar feed is read after the feed (K86, events.ts).

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';
import { eventsConfig, syncEvents } from './events.ts';
import type { EventsAdapter, EventsConfig, EventsResult } from './events.ts';
import {
  type ImportAdapter,
  type ImportCounts,
  type ImportInput,
  parseExport,
} from './importer.ts';

export interface SyncInput extends EventsConfig {
  source_key: string;
  feed_url: string;
  timeout_ms: number;
  max_bytes: number;
  /** The source's section names (its own words) mapped to section codes. */
  sections: Record<string, string>;
}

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

export type SyncCounts = Record<'ingested' | 'updated' | 'unchanged' | 'skipped', number>;

export interface SyncAdapter extends ImportAdapter {
  /** The feed's or export's text. Never throws: timeout, network, provider_*, too_large;
   *  not_https when httpsOnly and a redirect left https. */
  fetchFeed(
    url: string,
    limits: { timeoutMs: number; maxBytes: number; accept?: string; httpsOnly?: boolean },
  ): Promise<Result<string>>;
  /** api.sync_source: ingests the items, or records the error code. */
  sync(sourceKey: string, items: ArticleItem[], error: string | null): Promise<Result<SyncCounts>>;
  /** Logs the items left out, by index and id only. */
  skipped(skips: Skip[]): void;
}

export const TEASER_MAX = 300;
const MAX_ITEMS = 200;

// XML ---------------------------------------------------------------------------------------

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// Decoded in teasers only, after the markup is gone: HTML's own common names.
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

const isLink = (s: string | undefined): s is string =>
  s !== undefined && /^https?:\/\/\S+$/i.test(s) && s.length <= 2048;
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
  const headline = first('title');
  if (headline === undefined) return { id, reason: 'no_title' };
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

// The function ------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;

const isHttps = (s: string) => isLink(s) && /^https:\/\//i.test(s);

const isKey = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(v);

export function parse(body: unknown): Result<SyncInput | ImportInput> {
  if (!isRecord(body)) return err('invalid');
  const { source_key, feed_url, export_url, sections = {} } = body;
  const timeout_ms = clamp(body.timeout_ms, 1000, 60000, 15000);
  if (export_url !== undefined) {
    // The export carries contact details, so it is only fetched over https.
    if (!isKey(source_key) || typeof export_url !== 'string' || !isHttps(export_url)) {
      return err('invalid');
    }
    const max_bytes = clamp(body.max_bytes, 1000, 10_000_000, 10_000_000);
    return ok({ source_key, export_url, timeout_ms, max_bytes });
  }
  const max_bytes = clamp(body.max_bytes, 1000, 10_000_000, 2_000_000);
  if (
    !isKey(source_key) ||
    typeof feed_url !== 'string' ||
    !isLink(feed_url) ||
    !isRecord(sections) ||
    !Object.values(sections).every((code) => typeof code === 'string')
  ) {
    return err('invalid');
  }
  // A bad events config (K86) stops only the events run, which records it.
  const events = eventsConfig(body);
  return ok({ source_key, feed_url, timeout_ms, max_bytes, sections, ...events } as SyncInput);
}

export type SyncResult = SyncCounts & { malformed: number };

/** Records the failure for the next run, then returns its code. */
async function failed(adapter: SyncAdapter, key: string, error: string, code: string) {
  const recorded = await adapter.sync(key, [], error);
  return recorded.ok ? err<SyncResult>(code) : recorded;
}

const JSON_ACCEPT = 'application/json, */*;q=0.1';

/** An import run: fetch the export, send its rows, log the rows the database refused. */
export async function handleImport(
  input: ImportInput,
  adapter: SyncAdapter,
): Promise<Result<ImportCounts>> {
  const { timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  const limits = { timeoutMs, maxBytes, accept: JSON_ACCEPT, httpsOnly: true };
  const key = input.source_key;
  const doc = await adapter.fetchFeed(input.export_url, limits);
  const rows = doc.ok ? parseExport(doc.value) : doc;
  if (!rows.ok) {
    const error = `${doc.ok ? 'parse' : 'fetch'}:${rows.code}`;
    const recorded = await adapter.importSource(key, null, error);
    return recorded.ok ? err(rows.code) : recorded;
  }
  const run = await adapter.importSource(key, rows.value, null);
  if (!run.ok) return run;
  if (run.value === null) return err('unknown');
  if (run.value.failed.length > 0) adapter.rowsFailed(run.value.failed);
  return ok(run.value);
}

export function handle(
  input: SyncInput | ImportInput,
  adapter: SyncAdapter,
): Promise<Result<SyncResult | ImportCounts>> {
  return 'export_url' in input ? handleImport(input, adapter) : handleFeed(input, adapter);
}

export async function handleFeed(
  input: SyncInput,
  adapter: SyncAdapter,
): Promise<Result<SyncResult>> {
  const { timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  // Members read the feed as the source's own words, so it only comes over https. An http
  // address is recorded like a failed fetch, so the source check names it.
  const feed = isHttps(input.feed_url)
    ? await adapter.fetchFeed(input.feed_url, { timeoutMs, maxBytes, httpsOnly: true })
    : err<string>('not_https');
  if (!feed.ok) return failed(adapter, input.source_key, `fetch:${feed.code}`, feed.code);
  const parsed = parseFeed(feed.value, input.sections);
  if (!parsed.ok) return failed(adapter, input.source_key, `parse:${parsed.code}`, parsed.code);

  const { items, skips } = parsed.value;
  if (skips.length > 0) adapter.skipped(skips);
  const synced = await adapter.sync(input.source_key, items, null);
  return synced.ok ? ok({ ...synced.value, malformed: skips.length }) : synced;
}

export type SourceResult = SyncResult & { events?: EventsResult };

/** An import (K78) runs alone; a feed run syncs the feed, then the events feed if the
 *  source has one (K86). Each records its own outcome. */
export async function handleSource(
  input: SyncInput | ImportInput,
  adapter: SyncAdapter & EventsAdapter,
  now = Date.now(),
): Promise<Result<SourceResult | ImportCounts>> {
  if ('export_url' in input) return handleImport(input, adapter);
  const feed = await handleFeed(input, adapter);
  const { source_key, events_url, events_time_zone, events_invalid } = input;
  if (events_invalid) {
    const recorded = await adapter.syncEvents(source_key, [], 'config:invalid');
    return !feed.ok ? feed : recorded.ok ? err('events_config_invalid') : recorded;
  }
  if (events_url === undefined || events_time_zone === undefined) return feed;
  const events = await syncEvents({ ...input, events_url, events_time_zone }, adapter, now);
  if (!feed.ok) return feed;
  return events.ok ? ok({ ...feed.value, events: events.value }) : events;
}

export const spec: FunctionSpec<
  SyncInput | ImportInput,
  SourceResult | ImportCounts,
  SyncAdapter & EventsAdapter
> = {
  name: 'sync-sources',
  callers: ['cron', 'service'],
  parse,
  handle: (input, adapter) => handleSource(input, adapter),
};
