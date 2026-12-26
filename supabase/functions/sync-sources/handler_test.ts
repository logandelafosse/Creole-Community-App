import { assertEquals } from '@std/assert';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter } from './adapter.ts';
import {
  type ArticleItem,
  handle,
  parse,
  parseFeed,
  type Skip,
  spec,
  type SyncAdapter,
  type SyncCounts,
  type SyncInput,
  TEASER_MAX,
} from './handler.ts';

const fixture = (name: string) => Deno.readTextFile(new URL(`./fixtures/${name}`, import.meta.url));

// Section names as the source's config holds them (Jou Jordi's data).
const SECTIONS = { Nouvèl: 'news', Lamizik: 'music' };

const input = (over: Partial<SyncInput> = {}): SyncInput => ({
  source_key: 'jou_jordi',
  feed_url: 'https://example.com/feed/',
  timeout_ms: 15000,
  max_bytes: 2000000,
  sections: SECTIONS,
  ...over,
});

const PAGE = '<!doctype html><html><head><title>Page</title></head><body>Not a feed</body></html>';
const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;

type Fake = SyncAdapter & {
  synced: Array<[string, ArticleItem[], string | null]>;
  skips: Skip[][];
};

function fake(feed: Result<string>, sync?: Result<SyncCounts>): Fake {
  const f: Fake = {
    synced: [],
    skips: [],
    fetchFeed: () => Promise.resolve(feed),
    sync: (key, items, error) => {
      f.synced.push([key, items, error]);
      const n = { ingested: items.length, updated: 0, unchanged: 0, skipped: 0 };
      return Promise.resolve(sync ?? ok(n));
    },
    skipped: (skips) => {
      f.skips.push(skips);
    },
    importSource: () => Promise.resolve(err('unknown')),
    rowsFailed: () => {},
  };
  return f;
}

Deno.test('the spec runs from cron or the server, with a source and its feed', () => {
  assertEquals(spec.name, 'sync-sources');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(
    parse({ source_key: 'jou_jordi', feed_url: 'https://example.com/feed/', sections: SECTIONS }),
    ok(input()),
  );
  assertEquals(parse({ source_key: 'jou_jordi' }), err('invalid'));
  assertEquals(parse({ source_key: 'Bad Key', feed_url: 'https://e.com/' }), err('invalid'));
  assertEquals(parse({ source_key: 'jou_jordi', feed_url: 'file:///etc/passwd' }), err('invalid'));
  assertEquals(
    parse({ source_key: 'jou_jordi', feed_url: 'https://e.com/', sections: { a: 1 } }),
    err('invalid'),
  );
  assertEquals(parse(null), err('invalid'));
});

Deno.test('a saved feed parses into article metadata, exactly as written', async () => {
  const parsed = parseFeed(await fixture('feed.xml'), SECTIONS);
  assertEquals(parsed.ok, true);
  if (!parsed.ok) return;
  assertEquals(parsed.value.skips, []);
  assertEquals(JSON.stringify(parsed).includes('FULL BODY'), false, 'the body is never read');
  assertEquals(parsed.value.items, [
    {
      external_id: 'sample-1001',
      headline: 'Sample headline 1',
      teaser: 'First sample teaser & more.',
      author: 'Sample Author',
      published_at: '2026-12-17T14:30:00.000Z',
      image_url: 'https://example.com/img/1.jpg',
      section: 'Nouvèl',
      url: 'https://example.com/2026/12/sample-1/',
    },
    {
      external_id: 'https://example.com/2026/12/sample-2/',
      headline: 'Sample headline 2 & \u201cquoted\u201d ò è é',
      teaser: 'Second sample teaser',
      author: 'editor@example.com (Sample Editor)',
      published_at: '2026-12-16T15:00:00.000Z',
      image_url: 'https://example.com/img/2.jpg',
      section: 'Lamizik',
      url: 'https://example.com/2026/12/sample-2/',
    },
    {
      external_id: 'https://example.com/?p=1003',
      headline: 'Sample headline 3',
      teaser: 'Escaped sample teaser',
      image_url: 'https://example.com/img/3.jpg',
      url: 'https://example.com/2026/12/sample-3/',
    },
  ]);
});

Deno.test('a malformed item is skipped and reported by index; the rest go in', async () => {
  const parsed = parseFeed(await fixture('malformed.xml'), SECTIONS);
  if (!parsed.ok) throw new Error(parsed.code);
  assertEquals(
    parsed.value.items.map((i) => i.external_id),
    ['good-1'],
  );
  assertEquals(parsed.value.skips, [
    { index: 1, id: 'no-title-2', reason: 'no_title' },
    { index: 2, reason: 'no_id' },
    { index: 3, id: 'bad-link-4', reason: 'no_link' },
  ]);
});

Deno.test('a web page or junk is not a feed', () => {
  assertEquals(parseFeed(PAGE, SECTIONS), err('not_rss'));
  assertEquals(parseFeed('', SECTIONS), err('not_rss'));
  assertEquals(parseFeed('{"items": []}', SECTIONS), err('not_rss'));
});

Deno.test('CDATA and comments cannot break items apart', () => {
  const parsed = parseFeed(
    rss(
      '<!-- <item><title>ghost</title></item> -->' +
        '<item><title><![CDATA[A </item> <b>&amp;</b>]]></title><link>https://e.com/1</link></item>',
    ),
    {},
  );
  if (!parsed.ok) throw new Error(parsed.code);
  assertEquals(
    parsed.value.items.map((i) => i.headline),
    ['A </item> <b>&amp;</b>'],
  );
});

const itemIn = (inner: string) => {
  const parsed = parseFeed(rss(`<item><link>https://e.com/1</link>${inner}</item>`), {});
  return parsed.ok ? parsed.value.items[0] : undefined;
};

Deno.test('a NUL is dropped, since jsonb would refuse the whole RPC', () => {
  const item = itemIn('<title>A\u0000B</title><description>t\u0000x</description>');
  assertEquals([item?.headline, item?.teaser], ['AB', 'tx']);
});

Deno.test('an http image is left out; only https images are kept', () => {
  const image = (inner: string) => itemIn(`<title>T</title>${inner}`)?.image_url;
  assertEquals(image('<enclosure url="http://e.com/i.jpg" type="image/jpeg"/>'), undefined);
  const img = '<description>&lt;img src="https://e.com/b.jpg"&gt;</description>';
  assertEquals(image(`<media:content url="http://e.com/a.jpg"/>${img}`), 'https://e.com/b.jpg');
});

Deno.test('a long teaser is cut on a word, with its markup and scripts gone', () => {
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const parsed = parseFeed(
    rss(
      `<item><title>T</title><link>https://e.com/1</link><description><![CDATA[` +
        `<script>bad()</script><p>${words}</p>]]></description></item>`,
    ),
    {},
  );
  if (!parsed.ok) throw new Error(parsed.code);
  const teaser = parsed.value.items[0]?.teaser ?? '';
  assertEquals(teaser.length <= TEASER_MAX, true);
  assertEquals(teaser.startsWith('word0 word1 '), true);
  assertEquals(teaser.endsWith('\u2026'), true);
  assertEquals(teaser.includes('bad()'), false);
});

Deno.test('a sync sends the parsed items through one RPC', async () => {
  const f = fake(ok(await fixture('feed.xml')));
  const result = await handle(input(), f);
  assertEquals(result, ok({ ingested: 3, updated: 0, unchanged: 0, skipped: 0, malformed: 0 }));
  assertEquals(f.synced.length, 1);
  assertEquals(f.synced[0]?.[0], 'jou_jordi');
  assertEquals(f.synced[0]?.[2], null);
  assertEquals(f.skips, []);
});

Deno.test('malformed items are reported and the rest are synced', async () => {
  const f = fake(ok(await fixture('malformed.xml')));
  const result = await handle(input(), f);
  assertEquals(result, ok({ ingested: 1, updated: 0, unchanged: 0, skipped: 0, malformed: 3 }));
  assertEquals(f.skips[0]?.length, 3);
});

for (const code of ['timeout', 'network', 'provider_unavailable', 'too_large']) {
  Deno.test(`a failed fetch (${code}) is recorded and returned, not thrown`, async () => {
    const f = fake(err(code));
    assertEquals(await handle(input(), f), err(code));
    assertEquals(f.synced, [['jou_jordi', [], `fetch:${code}`]]);
  });
}

Deno.test('a feed that is not RSS is recorded as a parse error', async () => {
  const f = fake(ok(PAGE));
  assertEquals(await handle(input(), f), err('not_rss'));
  assertEquals(f.synced, [['jou_jordi', [], 'parse:not_rss']]);
});

Deno.test('a failed RPC is returned', async () => {
  const f = fake(ok(await fixture('feed.xml')), err('network'));
  assertEquals(await handle(input(), f), err('network'));
});

// Badly formed feeds ----------------------------------------------------------------------

// Half a megabyte each, or the two megabytes a feed may have. A forward scan reads one in a
// few dozen milliseconds; a reader that goes back over the text from every opening tag needs
// seconds to minutes, so the limit below has room for a slow machine.
const FULL = 2_000_000;
const many = (part: string, size = 500_000) => part.repeat(Math.ceil(size / part.length));
const GOOD = '<item><title>T</title><link>https://e.com/1</link></item>';
const withDescription = (html: string) =>
  rss(GOOD.replace('</item>', `<description><![CDATA[${html}]]></description></item>`));

const BADLY_FORMED: Record<string, string> = {
  'CDATA never closed': rss(GOOD + many('<![CDATA[')),
  'comments never closed': rss(GOOD + many('<!--')),
  'items never closed': rss(GOOD + many('<item>', FULL)),
  'item tags never ended': rss(GOOD + many('<item ', FULL)),
  'scripts never closed': withDescription(many('<script')),
  'scripts and styles never closed': withDescription(many('<script><style>')),
  'images never ended': withDescription(many('<img ')),
  'tags never ended': withDescription(many('<')),
  'one long attribute name': withDescription(`<img ${many('a')}>`),
  'closing tags never ended': rss(GOOD + '<item>' + many('</item ', FULL)),
  'one field never closed, many times': rss(
    GOOD.replace('</item>', `${many('<guid>', FULL)}</item>`),
  ),
};

for (const [name, xml] of Object.entries(BADLY_FORMED)) {
  Deno.test(`a badly formed feed is read in one pass: ${name}`, () => {
    const start = performance.now();
    const parsed = parseFeed(xml, SECTIONS);
    const ms = performance.now() - start;
    assertEquals(ms < 1500, true, `took ${Math.round(ms)} ms`);
    assertEquals(parsed.ok && parsed.value.items[0]?.headline, 'T');
  });
}

Deno.test('text that looks like a CDATA marker is dropped, never expanded', () => {
  const parsed = parseFeed(
    rss(
      '<item><title><![CDATA[Title]]></title><link>https://e.com/1</link>' +
        '<description>a\ue0000\ue001b</description></item>',
    ),
    {},
  );
  assertEquals(parsed.ok && parsed.value.items[0]?.teaser, 'a0b');
});

Deno.test('an unclosed script does not stop a closed style from being removed', () => {
  const item = itemIn(
    '<title>T</title><description><![CDATA[<script>one<style>p{}</style> two <b>x</b> 1 < 2]]></description>',
  );
  assertEquals(item?.teaser, 'one two x 1 < 2');
});

Deno.test('a feed address that is not https is recorded, and nothing is fetched', async () => {
  const f = fake(ok(await fixture('feed.xml')));
  let fetched = 0;
  f.fetchFeed = () => {
    fetched += 1;
    return Promise.resolve(err('network'));
  };
  const result = await handle(input({ feed_url: 'http://example.com/feed/' }), f);
  assertEquals(result, err('not_https'));
  assertEquals(f.synced, [['jou_jordi', [], 'fetch:not_https']]);
  assertEquals(fetched, 0);
});

Deno.test('the feed is fetched over https only, redirects included', async () => {
  const f = fake(ok(await fixture('feed.xml')));
  const asked: unknown[] = [];
  const page = f.fetchFeed;
  f.fetchFeed = (url, limits) => {
    asked.push(limits);
    return page(url, limits);
  };
  await handle(input(), f);
  assertEquals(asked, [{ timeoutMs: 15000, maxBytes: 2000000, httpsOnly: true }]);
});

// The adapter -----------------------------------------------------------------------------

function adapterWith(reply: () => Promise<Response>) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const lines: string[] = [];
  const a = makeAdapter({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({
        data: [{ ingested: 1, updated: 0, unchanged: 0, skipped: 0 }],
        error: null,
      });
    },
    fetch: (() => reply()) as typeof fetch,
    log: makeLogger('sync-sources', (l) => lines.push(l)),
  });
  return { a, calls, lines };
}

const limits = { timeoutMs: 1000, maxBytes: 100 };

Deno.test('the adapter reads a feed and maps HTTP failures to codes', async () => {
  const good = adapterWith(() => Promise.resolve(new Response('<rss/>', { status: 200 })));
  assertEquals(await good.a.fetchFeed('https://e.com/', limits), ok('<rss/>'));
  const down = adapterWith(() => Promise.resolve(new Response('x', { status: 503 })));
  assertEquals(await down.a.fetchFeed('https://e.com/', limits), err('provider_unavailable'));
  const gone = adapterWith(() => Promise.resolve(new Response('x', { status: 404 })));
  assertEquals(await gone.a.fetchFeed('https://e.com/', limits), err('provider_refused'));
  const big = adapterWith(() => Promise.resolve(new Response('x'.repeat(101))));
  assertEquals(await big.a.fetchFeed('https://e.com/', limits), err('too_large'));
  const slow = adapterWith(() => Promise.reject(new DOMException('slow', 'TimeoutError')));
  assertEquals(await slow.a.fetchFeed('https://e.com/', limits), err('timeout'));
  const off = adapterWith(() => Promise.reject(new TypeError('connection refused')));
  assertEquals(await off.a.fetchFeed('https://e.com/', limits), err('network'));
});

Deno.test('the adapter calls api.sync_source and logs skips by index only', async () => {
  const { a, calls, lines } = adapterWith(() => Promise.resolve(new Response('')));
  assertEquals(
    await a.sync('jou_jordi', [], 'fetch:timeout'),
    ok({ ingested: 1, updated: 0, unchanged: 0, skipped: 0 }),
  );
  assertEquals(calls, [
    ['sync_source', { source_key: 'jou_jordi', items: [], error: 'fetch:timeout' }],
  ]);
  a.skipped([{ index: 2, id: 'x-2', reason: 'no_title' }]);
  const line = JSON.parse(lines[0] ?? '{}');
  assertEquals(
    [line.event, line.index, line.id, line.reason],
    ['item_skipped', 2, 'x-2', 'no_title'],
  );
});
