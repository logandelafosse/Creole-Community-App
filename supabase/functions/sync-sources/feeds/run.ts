// sync-sources, one feed of the list: the request names the feed's row, its address and its
// adapter. A run asks for the feed only if it changed, reads it with the adapter and calls
// api.sync_feed once, with the items, `not_modified` or the error code. The database pairs
// the languages and does the rest. A first load (follow_older) reads the older pages too.

import { err, ok, type Result } from '../../_shared/result.ts';
import { clamp, isHttps, validatorOf } from '../fields.ts';
import { type AdapterName, ADAPTERS, isAdapter } from './registry.ts';
import { type FeedItem, MAX_ITEMS, type Skip } from './rss.ts';

export interface FeedInput {
  feed_id: string;
  feed_url: string;
  adapter: AdapterName;
  etag?: string;
  last_modified?: string;
  follow_older: boolean;
  timeout_ms: number;
  max_bytes: number;
}

export interface FeedRequest {
  url: string;
  timeoutMs: number;
  maxBytes: number;
  etag?: string;
  lastModified?: string;
}

interface Validators {
  etag?: string;
  last_modified?: string;
}
export type FeedPage = Validators &
  ({ text: string; not_modified?: undefined } | { not_modified: true });

/** An item left out: its id, so that the database knows it is still in the feed, or `{}`. */
export type LeftOut = { external_id?: string };

/** What api.sync_feed is told: the items, or none with an error code or not_modified. */
export type FeedOutcome = Validators & {
  items: Array<FeedItem | LeftOut>;
  error?: string;
  not_modified?: true;
};

/** An item left out, on which page of the run (from 1). */
export type FeedSkip = Skip & { page: number };

/** Why the page after a full one could not be asked for. */
export type NotFollowed = 'no_dates' | 'offset_ignored';

export type SyncCounts = Record<'ingested' | 'updated' | 'unchanged' | 'skipped', number>;

export interface FeedsAdapter {
  /** One page over https, or not_modified. Never throws: the codes of fetchText. */
  fetchPage(request: FeedRequest): Promise<Result<FeedPage>>;
  wait(ms: number): Promise<void>;
  /** api.sync_feed: takes the items, or records the outcome. */
  syncFeed(feedId: string, outcome: FeedOutcome): Promise<Result<SyncCounts>>;
  /** Logs the items left out, by feed, page, index and id only. */
  feedSkipped(feedId: string, skips: FeedSkip[]): void;
  /** Logs that a first load ended early, at which page and why. */
  notFollowed(feedId: string, page: number, reason: NotFollowed): void;
}

export type FeedResult = SyncCounts & { malformed: number; pages: number };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseFeedRow(body: Record<string, unknown>): Result<FeedInput> {
  const { feed_id, feed_url, adapter } = body;
  if (
    typeof feed_id !== 'string' ||
    !UUID.test(feed_id) ||
    typeof feed_url !== 'string' ||
    !isHttps(feed_url) ||
    !URL.canParse(feed_url) ||
    !isAdapter(adapter)
  ) {
    return err('invalid');
  }
  return ok({
    feed_id,
    feed_url,
    adapter,
    etag: validatorOf(body.etag),
    last_modified: validatorOf(body.last_modified),
    follow_older: body.follow_older === true,
    timeout_ms: clamp(body.timeout_ms, 1000, 60000, 15000),
    max_bytes: clamp(body.max_bytes, 1000, 10_000_000, 2_000_000),
  });
}

const FULL_PAGE = 20;
const OLDER_PAGES = 5;
const OLDER_WAIT_MS = 1000;
// Six fetches and five waits must end within the 150 seconds a function may run.
const PAGED_TIMEOUT_MS = 20_000;
const PAGED_MAX_BYTES = 3_000_000;

/** The same address, on the same host, for the items published before `before`. */
function olderUrl(feedUrl: string, before: number): string {
  const url = new URL(feedUrl);
  url.searchParams.set('offset', String(before));
  return url.href;
}

type Read = Validators & {
  items: FeedOutcome['items'];
  skips: FeedSkip[];
  pages: number;
  not_modified?: true;
};

/** What is sent: each item read, then those left out that no page had whole. */
function toSend(items: Map<string, FeedItem>, skips: FeedSkip[]): FeedOutcome['items'] {
  const ids = new Set(skips.flatMap(({ id }) => (id === undefined || items.has(id) ? [] : [id])));
  const left: LeftOut[] = [...ids].map((external_id) => ({ external_id }));
  const noId = skips.filter(({ id }) => id === undefined).map(() => ({}));
  return [...items.values(), ...left, ...noId].slice(0, MAX_ITEMS);
}

/** The feed's items, newest page first, each once. A failure's code starts with its step. */
async function readFeed(input: FeedInput, adapter: FeedsAdapter): Promise<Result<Read>> {
  const { read, paged } = ADAPTERS[input.adapter];
  const follow = paged && input.follow_older;
  const timeoutMs = follow ? Math.min(input.timeout_ms, PAGED_TIMEOUT_MS) : input.timeout_ms;
  const maxBytes = follow ? Math.min(input.max_bytes, PAGED_MAX_BYTES) : input.max_bytes;
  const ask = { timeoutMs, maxBytes };
  // A first load is read whole, so it never asks "only if it changed".
  const validators = input.follow_older
    ? {}
    : { etag: input.etag, lastModified: input.last_modified };

  const items = new Map<string, FeedItem>();
  const skips: FeedSkip[] = [];
  let kept: Validators = {};
  let page = await adapter.fetchPage({ url: input.feed_url, ...ask, ...validators });
  let asked = Infinity;
  for (let pages = 1; ; pages += 1) {
    if (!page.ok) return err(`fetch:${page.code}`);
    const { etag, last_modified } = page.value;
    if (page.value.not_modified) {
      // The validators that matched still hold where the 304 names none.
      kept = { etag: etag ?? input.etag, last_modified: last_modified ?? input.last_modified };
      return ok({ items: [], skips, pages, not_modified: true, ...kept });
    }
    if (pages === 1) kept = { etag, last_modified };
    const parsed = read(page.value.text);
    if (!parsed.ok) return err(`parse:${parsed.code}`);
    const got = parsed.value;
    for (const item of got.items) {
      if (!items.has(item.external_id)) items.set(item.external_id, item);
    }
    skips.push(...got.skips.map((skip) => ({ page: pages, ...skip })));

    const full = got.items.length + got.skips.length >= FULL_PAGE;
    const more = follow && full && pages <= OLDER_PAGES;
    // The last dated item, not the oldest: one stray old date must not skip what is between.
    const last = got.items.findLast((item) => item.published_at !== undefined)?.published_at;
    const before = last === undefined ? NaN : Date.parse(last);
    if (!more || !(before < asked)) {
      if (more) {
        const reason = last === undefined ? 'no_dates' : 'offset_ignored';
        adapter.notFollowed(input.feed_id, pages, reason);
      }
      return ok({ items: toSend(items, skips), skips, pages, ...kept });
    }
    asked = before;
    await adapter.wait(OLDER_WAIT_MS);
    page = await adapter.fetchPage({ url: olderUrl(input.feed_url, before), ...ask });
  }
}

/** Reads the feed, then records what came of it, once: a failed page fails the whole run. */
export async function handleFeedRow(
  input: FeedInput,
  adapter: FeedsAdapter,
): Promise<Result<FeedResult>> {
  const feed = await readFeed(input, adapter);
  if (!feed.ok) {
    const recorded = await adapter.syncFeed(input.feed_id, { items: [], error: feed.code });
    return recorded.ok ? err(feed.code.replace(/^\w+:/, '')) : recorded;
  }
  const { skips, pages, ...outcome } = feed.value;
  if (skips.length > 0) adapter.feedSkipped(input.feed_id, skips);
  const synced = await adapter.syncFeed(input.feed_id, outcome);
  return synced.ok ? ok({ ...synced.value, malformed: skips.length, pages }) : synced;
}
