import { assertEquals } from '@std/assert';
import { err } from '../../_shared/result.ts';
import { rss as reader, TEASER_MAX } from './rss.ts';

const parseFeed = reader.read;
const fixture = (name: string) =>
  Deno.readTextFile(new URL(`../fixtures/${name}`, import.meta.url));

const PAGE = '<!doctype html><html><head><title>Page</title></head><body>Not a feed</body></html>';
const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;

Deno.test('a saved feed parses into article metadata, exactly as written', async () => {
  const parsed = parseFeed(await fixture('feed.xml'));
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
      url: 'https://example.com/2026/12/sample-1/',
      slug: 'sample-1',
    },
    {
      external_id: 'https://example.com/2026/12/sample-2/',
      headline: 'Sample headline 2 & \u201cquoted\u201d ò è é',
      teaser: 'Second sample teaser',
      author: 'editor@example.com (Sample Editor)',
      published_at: '2026-12-16T15:00:00.000Z',
      image_url: 'https://example.com/img/2.jpg',
      url: 'https://example.com/2026/12/sample-2/',
      slug: 'sample-2',
    },
    {
      external_id: 'https://example.com/?p=1003',
      headline: 'Sample headline 3',
      teaser: 'Escaped sample teaser',
      image_url: 'https://example.com/img/3.jpg',
      url: 'https://example.com/2026/12/sample-3/',
      slug: 'sample-3',
    },
  ]);
});

Deno.test('a malformed item is skipped and reported by index; the rest go in', async () => {
  const parsed = parseFeed(await fixture('malformed.xml'));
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
  assertEquals(parseFeed(PAGE), err('not_rss'));
  assertEquals(parseFeed(''), err('not_rss'));
  assertEquals(parseFeed('{"items": []}'), err('not_rss'));
});

Deno.test('CDATA and comments cannot break items apart', () => {
  const parsed = parseFeed(
    rss(
      '<!-- <item><title>ghost</title></item> -->' +
        '<item><title><![CDATA[A </item> <b>&amp;</b>]]></title><link>https://e.com/1</link></item>',
    ),
  );
  if (!parsed.ok) throw new Error(parsed.code);
  assertEquals(
    parsed.value.items.map((i) => i.headline),
    ['A </item> <b>&</b>'],
  );
});

const itemIn = (inner: string) => {
  const parsed = parseFeed(rss(`<item><link>https://e.com/1</link>${inner}</item>`));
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
  );
  if (!parsed.ok) throw new Error(parsed.code);
  const teaser = parsed.value.items[0]?.teaser ?? '';
  assertEquals(teaser.length <= TEASER_MAX, true);
  assertEquals(teaser.startsWith('word0 word1 '), true);
  assertEquals(teaser.endsWith('\u2026'), true);
  assertEquals(teaser.includes('bad()'), false);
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
    const parsed = parseFeed(xml);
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
  );
  assertEquals(parsed.ok && parsed.value.items[0]?.teaser, 'a0b');
});

Deno.test('an unclosed script does not stop a closed style from being removed', () => {
  const item = itemIn(
    '<title>T</title><description><![CDATA[<script>one<style>p{}</style> two <b>x</b> 1 < 2]]></description>',
  );
  assertEquals(item?.teaser, 'one two x 1 < 2');
});
