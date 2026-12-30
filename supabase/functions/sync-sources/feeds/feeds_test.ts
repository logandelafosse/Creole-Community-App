import { assertEquals } from '@std/assert';
import { makeLogger } from '../../_shared/log.ts';
import { err, ok, type Result } from '../../_shared/result.ts';
import { makeAdapter, makeEventsAdapter, makeFeedsAdapter } from '../adapter.ts';
import { spec, type SyncCounts } from '../handler.ts';
import { ADAPTERS } from './registry.ts';
import { slugOf } from './rss.ts';
import {
  type FeedInput,
  type FeedOutcome,
  type FeedPage,
  type FeedRequest,
  type FeedsAdapter,
  type FeedSkip,
  handleFeedRow,
  parseFeedRow,
} from './run.ts';

const fixture = (name: string) =>
  Deno.readTextFile(new URL(`../fixtures/${name}`, import.meta.url));

const FEED_ID = '3f0c1a52-7d7e-4c39-9a51-0a4c0f6a1b2c';
const FEED_URL = 'https://joujordi.org/lapolitik-kr?format=RSS';
const body = (over: Record<string, unknown> = {}) => ({
  feed_id: FEED_ID,
  feed_url: FEED_URL,
  adapter: 'jou_jordi',
  etag: null,
  last_modified: null,
  follow_older: false,
  timeout_ms: 15000,
  max_bytes: 2000000,
  ...over,
});
const input = (over: Record<string, unknown> = {}): FeedInput => {
  const parsed = parseFeedRow(body(over));
  if (!parsed.ok) throw new Error(parsed.code);
  return parsed.value;
};

const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
const NEWEST = Date.UTC(2026, 9, 20);
const HOUR = 3_600_000;
const dateOf = (n: number) => new Date(NEWEST - n * HOUR);
/** Items `from` to `to`, newest first, one an hour. */
const itemsXml = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => from + i)
    .map(
      (n) =>
        `<item><title>Placeholder ${n}</title><link>https://joujordi.org/lapolitik-kr/p-${n}</link>` +
        `<guid isPermaLink="false">s:c:${n}</guid><pubDate>${dateOf(n).toUTCString()}</pubDate></item>`,
    )
    .join('');
const pageOf = (text: string, etag?: string, last_modified?: string): Result<FeedPage> =>
  ok({ text, etag, last_modified });
const NOT_MODIFIED: Result<FeedPage> = ok({ not_modified: true });

type Fake = FeedsAdapter & {
  asked: FeedRequest[];
  waits: number[];
  synced: Array<[string, FeedOutcome]>;
  skips: Array<[string, FeedSkip[]]>;
  stops: unknown[][];
};

function fake(pages: Array<Result<FeedPage>>, sync?: Result<SyncCounts>): Fake {
  const f: Fake = {
    asked: [],
    waits: [],
    synced: [],
    skips: [],
    stops: [],
    fetchPage: (request) => {
      f.asked.push(request);
      return Promise.resolve(pages[f.asked.length - 1] ?? err('network'));
    },
    wait: (ms) => {
      f.waits.push(ms);
      return Promise.resolve();
    },
    syncFeed: (feedId, outcome) => {
      f.synced.push([feedId, outcome]);
      const n = { ingested: outcome.items.length, updated: 0, unchanged: 0, skipped: 0 };
      return Promise.resolve(sync ?? ok(n));
    },
    feedSkipped: (feedId, skips) => {
      f.skips.push([feedId, skips]);
    },
    notFollowed: (...stop) => {
      f.stops.push(stop);
    },
  };
  return f;
}
const failure = (error: string): FeedOutcome => ({ items: [], error });

// The request -------------------------------------------------------------------------------

Deno.test('a request with a feed_id is a feed row; the old shapes stay as they were', () => {
  assertEquals(
    spec.parse(body({ etag: 'W/"abc"', last_modified: 'Tue, 20 Oct 2026 15:00:00 GMT' })),
    ok({
      feed_id: FEED_ID,
      feed_url: FEED_URL,
      adapter: 'jou_jordi',
      etag: 'W/"abc"',
      last_modified: 'Tue, 20 Oct 2026 15:00:00 GMT',
      follow_older: false,
      timeout_ms: 15000,
      max_bytes: 2000000,
    }),
  );
  const old = spec.parse({ source_key: 'jou_jordi', feed_url: 'https://e.com/f' });
  assertEquals(old.ok && 'source_key' in old.value && !('feed_id' in old.value), true);
  const load = spec.parse({ source_key: 'nouzot', export_url: 'https://e.com/x' });
  assertEquals(load.ok && 'export_url' in load.value, true);
});

Deno.test('an unknown adapter, an http feed or a bad uuid is refused', () => {
  for (const bad of [
    { adapter: 'atom' },
    { adapter: 'constructor' },
    { adapter: null },
    { feed_url: 'http://joujordi.org/lapolitik-kr?format=RSS' },
    { feed_url: 'file:///etc/passwd' },
    { feed_url: 'https://[' },
    { feed_id: 'not-a-uuid' },
    { feed_id: `${FEED_ID}0` },
    { feed_id: null },
  ]) {
    assertEquals(spec.parse(body(bad)), err('invalid'), JSON.stringify(bad));
  }
});

Deno.test('limits are the same as for a source; a validator that is no header is dropped', () => {
  const low = input({ timeout_ms: 1, max_bytes: 1 });
  assertEquals([low.timeout_ms, low.max_bytes], [1000, 1000]);
  const high = input({ timeout_ms: 1e9, max_bytes: 1e9 });
  assertEquals([high.timeout_ms, high.max_bytes], [60000, 10_000_000]);
  const none = input({ timeout_ms: undefined, max_bytes: undefined });
  assertEquals([none.timeout_ms, none.max_bytes], [15000, 2_000_000]);
  for (const bad of ['x'.repeat(256), 'a\r\nb: c', '', 7]) {
    const got = input({ etag: bad, last_modified: bad });
    assertEquals([got.etag, got.last_modified], [undefined, undefined]);
  }
});

// The adapters ------------------------------------------------------------------------------

Deno.test('the two language feeds of a section give the same slugs', async () => {
  const read = (xml: string) => {
    const parsed = ADAPTERS.jou_jordi.read(xml);
    if (!parsed.ok) throw new Error(parsed.code);
    return parsed.value.items;
  };
  const kr = read(await fixture('squarespace-kr.xml'));
  const en = read(await fixture('squarespace-en.xml'));
  const slugs = ['placeholder-story', 'plac\u00e9holder-two'];
  assertEquals(
    kr.map((i) => i.slug),
    slugs,
  );
  assertEquals(
    en.map((i) => i.slug),
    slugs,
  );
  assertEquals(
    [...kr, ...en].map((i) => i.external_id),
    ['site1:col1:item1kr', 'site1:col1:item2kr', 'site1:col2:item1en', 'site1:col2:item2en'],
  );
});

Deno.test('a slug is the last part of the link, decoded, NFC and in lower case', () => {
  const at = (path: string) => slugOf(`https://e.com${path}`);
  assertEquals(at('/a-kr/Some-Slug'), 'some-slug');
  assertEquals(at('/a-kr/slug/?x=1/2#three/four'), 'slug');
  assertEquals(at('/a-kr/caf%C3%A9'), 'caf\u00e9');
  assertEquals(at('/a-kr/cafe%CC%81'), 'caf\u00e9');
  assertEquals(at('/a-kr/cafe\u0301'), 'caf\u00e9');
  assertEquals(at('/a-kr/CAF\u00c9'), 'caf\u00e9');
  assertEquals(at('/a-kr/bad%zz'), 'bad%zz');
  assertEquals(at('/a-kr/a%00b'), 'a%00b', 'jsonb refuses U+0000');
  assertEquals(at('/'), undefined);
  assertEquals(slugOf('https://['), undefined);
});

Deno.test('a slug keeps an encoded slash, control character or whitespace encoded', () => {
  const at = (path: string) => slugOf(`https://e.com${path}`);
  assertEquals(at('/a-kr/Caf%C3%A9%2FTwo'), 'caf\u00e9%2ftwo', 'the rest is decoded');
  assertEquals(at('/a-kr/a%0Ab%09c%7Fd%C2%85e'), 'a%0ab%09c%7fd%c2%85e');
  assertEquals(at('/a-kr/a%20b%C2%A0c%E2%80%A8d'), 'a%20b%c2%a0c%e2%80%a8d');
});

Deno.test(
  'jou_jordi sends no author and rss does; neither sends a section or language',
  async () => {
    const xml = await fixture('squarespace-kr.xml');
    const [jj, plain] = [ADAPTERS.jou_jordi.read(xml), ADAPTERS.rss.read(xml)];
    if (!jj.ok || !plain.ok) throw new Error('not read');
    const item = {
      external_id: 'site1:col1:item1kr',
      headline: 'Placeholder headline 1 (kr feed)',
      teaser: 'Placeholder paragraph 1 & more. Second placeholder paragraph.',
      published_at: '2026-10-20T15:00:00.000Z',
      image_url: 'https://images.squarespace-cdn.com/content/v1/cover-1.jpg?format=1500w',
      url: 'https://joujordi.org/lapolitik-kr/placeholder-story',
      slug: 'placeholder-story',
    };
    assertEquals(jj.value.items[0], item);
    assertEquals(plain.value.items[0], { ...item, author: 'Placeholder Editor' });
    assertEquals(
      [jj.value, plain.value].map((v) => v.items.length),
      [2, 2],
    );
  },
);

Deno.test('the feed readers stay forward-only and drop U+0000', () => {
  for (const adapter of Object.values(ADAPTERS)) {
    const xml = rss(itemsXml(0, 1).replace('Placeholder', 'A\u0000B') + '<item>'.repeat(330_000));
    const start = performance.now();
    const parsed = adapter.read(xml);
    assertEquals(performance.now() - start < 1500, true);
    assertEquals(parsed.ok && parsed.value.items[0]?.headline, 'AB 0');
  }
});

Deno.test("a headline shows the characters that HTML's names stand for", () => {
  const titles = [
    'Placeholder&amp;nbsp;',
    '<![CDATA[Placeholder&nbsp;]]>',
    'A &amp;amp; B&amp;hellip;',
    'A &amp;lt;b&amp;gt; B',
    '&amp;nbsp;',
  ];
  const items = titles.map((t, n) => itemsXml(n, n + 1).replace(`Placeholder ${n}`, () => t));
  for (const adapter of Object.values(ADAPTERS)) {
    const parsed = adapter.read(rss(items.join('')));
    if (!parsed.ok) throw new Error(parsed.code);
    assertEquals(
      parsed.value.items.map((i) => i.headline),
      ['Placeholder', 'Placeholder', 'A & B\u2026', 'A <b> B'],
    );
    assertEquals(
      parsed.value.skips.map((s) => s.reason),
      ['no_title'],
    );
  }
});

// The run -----------------------------------------------------------------------------------

Deno.test('a run sends its items once, with the first page validators', async () => {
  const f = fake([pageOf(await fixture('squarespace-kr.xml'), '"e2"', 'date 2')]);
  const result = await handleFeedRow(input({ etag: '"e1"', last_modified: 'date 1' }), f);
  assertEquals(
    result,
    ok({ ingested: 2, updated: 0, unchanged: 0, skipped: 0, malformed: 0, pages: 1 }),
  );
  assertEquals(f.asked, [
    { url: FEED_URL, timeoutMs: 15000, maxBytes: 2000000, etag: '"e1"', lastModified: 'date 1' },
  ]);
  assertEquals(f.synced.length, 1);
  const [id, { items, ...rest }] = f.synced[0]!;
  assertEquals([id, items.length, rest], [FEED_ID, 2, { etag: '"e2"', last_modified: 'date 2' }]);
});

Deno.test('a 304 is a good run with no items, which keeps the validators it was sent', async () => {
  const f = fake([NOT_MODIFIED]);
  const result = await handleFeedRow(input({ etag: '"e1"', last_modified: 'date 1' }), f);
  assertEquals(result.ok, true);
  assertEquals(f.synced, [
    [FEED_ID, { items: [], not_modified: true, etag: '"e1"', last_modified: 'date 1' }],
  ]);
});

Deno.test('a 304 that names new validators replaces the ones it was sent', async () => {
  const sent = { etag: '"e1"', last_modified: 'date 1' };
  const both = fake([ok({ not_modified: true, etag: '"e2"', last_modified: 'date 2' })]);
  await handleFeedRow(input(sent), both);
  assertEquals(both.synced, [
    [FEED_ID, { items: [], not_modified: true, etag: '"e2"', last_modified: 'date 2' }],
  ]);
  const one = fake([ok({ not_modified: true, etag: '"e2"' })]);
  await handleFeedRow(input(sent), one);
  assertEquals(one.synced, [
    [FEED_ID, { items: [], not_modified: true, etag: '"e2"', last_modified: 'date 1' }],
  ]);
});

Deno.test('an item left out is sent by its id alone, or as {} without one', async () => {
  const items = itemsXml(0, 4)
    .replace('<title>Placeholder 0</title>', '')
    .replace(/<link>[^<]*p-1<\/link>/, '')
    .replace(/<link>[^<]*p-2<\/link><guid[^>]*>[^<]*<\/guid>/, '');
  const f = fake([pageOf(rss(items))]);
  const result = await handleFeedRow(input(), f);
  assertEquals(result.ok && 'malformed' in result.value && result.value.malformed, 3);
  const [good, ...left] = f.synced[0]?.[1].items ?? [];
  assertEquals(good?.external_id, 's:c:3');
  assertEquals(left, [{ external_id: 's:c:0' }, { external_id: 's:c:1' }, {}]);
});

Deno.test('an id left out in one place and read in another is sent once, as read', async () => {
  const untitled = itemsXml(19, 20).replace(/<title>.*<\/title>/, '');
  const f = fake([pageOf(rss(itemsXml(0, 19) + untitled)), pageOf(rss(itemsXml(19, 21)))]);
  await handleFeedRow(input({ follow_older: true }), f);
  const items = f.synced[0]?.[1].items ?? [];
  assertEquals(items.length, 21);
  assertEquals(
    items.every((i) => 'headline' in i),
    true,
  );
});

for (const code of [
  'timeout',
  'network',
  'provider_unavailable',
  'provider_refused',
  'too_large',
  'not_https',
]) {
  Deno.test(`a failed feed fetch (${code}) is recorded once and returned`, async () => {
    const f = fake([err(code)]);
    assertEquals(await handleFeedRow(input(), f), err(code));
    assertEquals(f.synced, [[FEED_ID, failure(`fetch:${code}`)]]);
  });
}

Deno.test('a page that is not RSS is recorded once as a parse error', async () => {
  const f = fake([pageOf('<!doctype html><title>x</title>', '"e2"')]);
  assertEquals(await handleFeedRow(input(), f), err('not_rss'));
  assertEquals(f.synced, [[FEED_ID, failure('parse:not_rss')]]);
});

Deno.test('a failed api.sync_feed is returned and not called again', async () => {
  const f = fake([pageOf(rss(itemsXml(0, 1)))], err('network'));
  assertEquals(await handleFeedRow(input(), f), err('network'));
  assertEquals(f.synced.length, 1);
  const g = fake([err('timeout')], err('network'));
  assertEquals(await handleFeedRow(input(), g), err('network'));
  assertEquals(g.synced.length, 1);
});

// Older pages -------------------------------------------------------------------------------

const older = (n: number) => `${FEED_URL}&offset=${dateOf(n).getTime()}`;

Deno.test('a page of 20 items leads to an older one, and 19 does not', async () => {
  const f = fake([pageOf(rss(itemsXml(0, 20)), '"e1"'), pageOf(rss(itemsXml(20, 23)), '"old"')]);
  const result = await handleFeedRow(input({ follow_older: true }), f);
  assertEquals(result.ok && 'pages' in result.value && result.value.pages, 2);
  assertEquals(
    f.asked.map((r) => r.url),
    [FEED_URL, older(19)],
  );
  assertEquals(f.waits, [1000]);
  assertEquals([f.synced.length, f.synced[0]?.[1].items.length], [1, 23]);
  assertEquals(f.synced[0]?.[1].etag, '"e1"', 'the validators are the first page');

  const short = fake([pageOf(rss(itemsXml(0, 19)))]);
  await handleFeedRow(input({ follow_older: true }), short);
  assertEquals([short.asked.length, short.waits.length], [1, 0]);
});

Deno.test('an item left out still counts towards a full page', async () => {
  const items = itemsXml(0, 20).replace('<title>Placeholder 3</title>', '');
  const f = fake([pageOf(rss(items)), pageOf(rss(itemsXml(20, 21)))]);
  await handleFeedRow(input({ follow_older: true }), f);
  assertEquals([f.asked.length, f.synced[0]?.[1].items.length], [2, 21]);
  assertEquals(f.skips, [[FEED_ID, [{ page: 1, index: 3, id: 's:c:3', reason: 'no_title' }]]]);
});

Deno.test('only jou_jordi follows, and only when asked', async () => {
  for (const over of [{ follow_older: false }, { adapter: 'rss', follow_older: true }]) {
    const f = fake([pageOf(rss(itemsXml(0, 20)))]);
    await handleFeedRow(input(over), f);
    assertEquals([f.asked.length, f.synced[0]?.[1].items.length], [1, 20]);
  }
});

Deno.test(
  'it stops after five older pages, a second apart, and no slower than it can',
  async () => {
    const pages = Array.from({ length: 9 }, (_, i) => pageOf(rss(itemsXml(i * 20, (i + 1) * 20))));
    const f = fake(pages);
    await handleFeedRow(input({ follow_older: true, timeout_ms: 60000 }), f);
    assertEquals([f.asked.length, f.synced[0]?.[1].items.length], [6, 120]);
    assertEquals(f.waits, [1000, 1000, 1000, 1000, 1000]);
    // Six fetches and the waits fit the 150 seconds a function may run.
    assertEquals(Math.max(...f.asked.map((r) => r.timeoutMs)) * 6 + 5000 < 150_000, true);
  },
);

Deno.test('an item seen on two pages is sent once; a page that repeats ends the run', async () => {
  const f = fake([
    pageOf(rss(itemsXml(0, 20))),
    pageOf(rss(itemsXml(18, 38))),
    pageOf(rss(itemsXml(18, 38))),
  ]);
  await handleFeedRow(input({ follow_older: true }), f);
  const ids = f.synced[0]?.[1].items.map((i) => i.external_id) ?? [];
  assertEquals([f.asked.length, ids.length, new Set(ids).size], [3, 38, 38]);
  assertEquals(f.stops, [[FEED_ID, 3, 'offset_ignored']]);
});

Deno.test('the next page starts from the last dated item, not from a stray old date', async () => {
  const old = new Date(Date.UTC(2001, 0, 1)).toUTCString();
  const first = itemsXml(0, 20)
    .replace(dateOf(4).toUTCString(), old)
    .replace(dateOf(19).toUTCString(), 'no date');
  const f = fake([
    pageOf(rss(first)),
    pageOf(rss(itemsXml(19, 39))),
    pageOf(rss(itemsXml(39, 41))),
  ]);
  await handleFeedRow(input({ follow_older: true }), f);
  assertEquals(
    f.asked.map((r) => r.url),
    [FEED_URL, older(18), older(38)],
  );
  assertEquals([f.synced[0]?.[1].items.length, f.stops], [41, []]);
});

Deno.test('a full page with no dates ends the run with a warning', async () => {
  const undated = itemsXml(0, 20).replace(/<pubDate>[^<]*<\/pubDate>/g, '');
  const f = fake([pageOf(rss(undated))]);
  assertEquals((await handleFeedRow(input({ follow_older: true }), f)).ok, true);
  assertEquals([f.asked.length, f.synced[0]?.[1].items.length], [1, 20]);
  assertEquals(f.stops, [[FEED_ID, 1, 'no_dates']]);

  const single = fake([pageOf(rss(undated))]);
  await handleFeedRow(input(), single);
  assertEquals(single.stops, [], 'a run that does not follow has nothing to warn of');
});

Deno.test('200 items are sent in all, the newest first', async () => {
  const f = fake([0, 1, 2, 3, 4, 5].map((i) => pageOf(rss(itemsXml(i * 50, (i + 1) * 50)))));
  await handleFeedRow(input({ follow_older: true }), f);
  const items = f.synced[0]?.[1].items ?? [];
  assertEquals([items.length, items.at(-1)?.external_id], [200, 's:c:199']);
});

Deno.test('a run that follows older pages reads at most 3 MB of each', async () => {
  const most = async (over: Record<string, unknown>) => {
    const f = fake([pageOf(rss(itemsXml(0, 20))), pageOf(rss(itemsXml(20, 21)))]);
    await handleFeedRow(input(over), f);
    return f.asked.map((r) => r.maxBytes);
  };
  const big = { max_bytes: 10_000_000 };
  assertEquals(await most({ ...big, follow_older: true }), [3_000_000, 3_000_000]);
  assertEquals(await most({ max_bytes: 5000, follow_older: true }), [5000, 5000]);
  assertEquals(await most(big), [10_000_000]);
});

Deno.test('a failed older page fails the whole run, recorded once', async () => {
  const f = fake([pageOf(rss(itemsXml(0, 20)), '"e1"'), err('timeout')]);
  assertEquals(await handleFeedRow(input({ follow_older: true }), f), err('timeout'));
  assertEquals(f.synced, [[FEED_ID, failure('fetch:timeout')]]);
  const g = fake([pageOf(rss(itemsXml(0, 20))), pageOf('<html></html>')]);
  assertEquals(await handleFeedRow(input({ follow_older: true }), g), err('not_rss'));
  assertEquals(g.synced, [[FEED_ID, failure('parse:not_rss')]]);
});

Deno.test('a first load is read whole: it sends no validators', async () => {
  const f = fake([pageOf(rss(itemsXml(0, 1)))]);
  await handleFeedRow(input({ follow_older: true, etag: '"e1"', last_modified: 'd' }), f);
  assertEquals([f.asked[0]?.etag, f.asked[0]?.lastModified], [undefined, undefined]);
});

// The outside calls -------------------------------------------------------------------------

function outside(reply: () => Response | Promise<Response>) {
  const rpcs: Array<[string, unknown]> = [];
  const requests: Array<[string, RequestInit | undefined]> = [];
  const lines: string[] = [];
  const deps = {
    service: (fn: string, args?: Record<string, unknown>) => {
      rpcs.push([fn, args]);
      const counts = { ingested: 1, updated: 2, unchanged: 3, skipped: 4 };
      return Promise.resolve({ data: [counts], error: null });
    },
    fetch: ((url: string, init?: RequestInit) => {
      requests.push([url, init]);
      return Promise.resolve(reply());
    }) as typeof fetch,
    log: makeLogger('sync-sources', (l) => lines.push(l)),
  };
  const adapter = { ...makeAdapter(deps), ...makeEventsAdapter(deps), ...makeFeedsAdapter(deps) };
  return { adapter, rpcs, requests, lines };
}
const headersOf = (init?: RequestInit) => init?.headers as Record<string, string>;
const REQUEST: FeedRequest = { url: FEED_URL, timeoutMs: 1000, maxBytes: 100 };

Deno.test(
  'the feed fetch names itself, asks conditionally and passes the validators on',
  async () => {
    const o = outside(
      () => new Response('<rss/>', { headers: { etag: 'W/"e2"', 'last-modified': 'date 2' } }),
    );
    assertEquals(
      await o.adapter.fetchPage({ ...REQUEST, etag: '"e1"', lastModified: 'date 1' }),
      ok({ text: '<rss/>', etag: 'W/"e2"', last_modified: 'date 2' }),
    );
    const sent = headersOf(o.requests[0]?.[1]);
    assertEquals(sent['user-agent'], 'NouzotFeedReader/1.0 (+https://nouzot.app)');
    assertEquals([sent['if-none-match'], sent['if-modified-since']], ['"e1"', 'date 1']);

    await o.adapter.fetchPage(REQUEST);
    const plain = headersOf(o.requests[1]?.[1]);
    assertEquals(['if-none-match' in plain, 'if-modified-since' in plain], [false, false]);

    const long = outside(() => new Response('<rss/>', { headers: { etag: 'x'.repeat(256) } }));
    const page = await long.adapter.fetchPage(REQUEST);
    assertEquals(page, ok({ text: '<rss/>', etag: undefined, last_modified: undefined }));
  },
);

Deno.test('a 304 is not_modified when it was asked for, and refused when it was not', async () => {
  const o = outside(() => new Response(null, { status: 304 }));
  assertEquals(
    await o.adapter.fetchPage({ ...REQUEST, etag: '"e1"' }),
    ok({ not_modified: true, etag: undefined, last_modified: undefined }),
  );
  assertEquals(await o.adapter.fetchPage(REQUEST), err('provider_refused'));

  const headers = { etag: '"e2"', 'last-modified': 'date 2' };
  const named = outside(() => new Response(null, { status: 304, headers }));
  assertEquals(
    await named.adapter.fetchPage({ ...REQUEST, etag: '"e1"' }),
    ok({ not_modified: true, etag: '"e2"', last_modified: 'date 2' }),
  );
});

Deno.test('the feed fetch maps failures to codes, and must end on https', async () => {
  const code = async (reply: () => Response | Promise<Response>, etag?: string) => {
    const page = await outside(reply).adapter.fetchPage({ ...REQUEST, etag });
    return page.ok ? 'ok' : page.code;
  };
  assertEquals(await code(() => new Response('x', { status: 503 })), 'provider_unavailable');
  assertEquals(await code(() => new Response('x', { status: 429 })), 'provider_unavailable');
  assertEquals(await code(() => new Response('x', { status: 404 })), 'provider_refused');
  assertEquals(await code(() => new Response('x'.repeat(101))), 'too_large');
  assertEquals(await code(() => Promise.reject(new DOMException('s', 'TimeoutError'))), 'timeout');
  assertEquals(await code(() => Promise.reject(new TypeError('refused'))), 'network');
  const moved = (url: string, status = 200) => {
    const res = new Response(status === 304 ? null : '<rss/>', { status });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };
  assertEquals(await code(() => moved('http://joujordi.org/x')), 'not_https');
  assertEquals(await code(() => moved('http://joujordi.org/x', 304), '"e1"'), 'not_https');
  assertEquals(await code(() => moved('https://joujordi.org/x', 304), '"e1"'), 'ok');
  assertEquals(await code(() => moved('https://www.joujordi.org/x')), 'ok');
});

Deno.test('a whole request ends in one api.sync_feed, and its logs hold no text', async () => {
  const xml = (await fixture('squarespace-kr.xml')).replace(
    /<link>.*placeholder-story<\/link>/,
    '',
  );
  const o = outside(() => new Response(xml, { headers: { etag: '"e1"' } }));
  const parsed = spec.parse(body());
  if (!parsed.ok) throw new Error(parsed.code);
  const result = await spec.handle(parsed.value, o.adapter, { kind: 'cron' });
  assertEquals(
    result,
    ok({ ingested: 1, updated: 2, unchanged: 3, skipped: 4, malformed: 1, pages: 1 }),
  );
  assertEquals(o.rpcs.length, 1);
  const [fn, args] = o.rpcs[0] as [string, Record<string, unknown>];
  assertEquals(fn, 'sync_feed');
  const sent = args.items as Array<Record<string, unknown>>;
  assertEquals([sent.length, sent[1]], [2, { external_id: 'site1:col1:item1kr' }]);
  assertEquals(
    { ...args, items: [] },
    {
      feed_id: FEED_ID,
      items: [],
      error: null,
      etag: '"e1"',
      last_modified: null,
      not_modified: false,
    },
  );
  assertEquals(o.lines.length, 1);
  const { at: _at, ...line } = JSON.parse(o.lines[0] ?? '{}');
  assertEquals(line, {
    level: 'warn',
    fn: 'sync-sources',
    event: 'item_skipped',
    feed_id: FEED_ID,
    page: 1,
    index: 0,
    id: 'site1:col1:item1kr',
    reason: 'no_link',
  });
});

Deno.test('a page that cannot be followed is logged by feed, page and reason', () => {
  const o = outside(() => new Response(''));
  o.adapter.notFollowed(FEED_ID, 2, 'offset_ignored');
  const { at: _at, ...line } = JSON.parse(o.lines[0] ?? '{}');
  assertEquals(line, {
    level: 'warn',
    fn: 'sync-sources',
    event: 'feed_not_followed',
    feed_id: FEED_ID,
    page: 2,
    reason: 'offset_ignored',
  });
});
