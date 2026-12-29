import { err, ok, type Client } from '@kv/kernel';

import {
  articleFromPreview,
  getSubscribeUrl,
  listArticles,
  listSections,
  pickVersion,
  type ArticleSummary,
} from '../index';

type Rpc = jest.Mock<Promise<unknown>, [string, Record<string, unknown>]>;

function fakeClient(result: unknown) {
  const rpc: Rpc = jest.fn(async (_name: string, _args: Record<string, unknown>) => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: string, over: Record<string, unknown> = {}) => ({
  article_id: id,
  post_id: `post-${id}`,
  source_key: 'jou_jordi',
  headline: `Headline ${id}`,
  teaser: 'A teaser.',
  author: 'A Writer',
  published_at: '2026-12-10T12:00:00Z',
  image_url: 'https://example.com/i.jpg',
  section_code: 'news',
  url: `https://example.com/a/${id}`,
  next_cursor: null,
  ...over,
});

// A version as the server sends it, and as the app reads it. English placeholders in every language.
const version = (lang: string, over: Record<string, unknown> = {}) => ({
  headline: `Headline ${lang}`,
  teaser: `Teaser ${lang}`,
  url: `https://example.com/${lang}/a`,
  image_url: `https://example.com/${lang}.jpg`,
  published_at: '2026-12-10T12:00:00Z',
  section_name: `Section ${lang}`,
  ...over,
});
const shown = (lang: string) => ({
  headline: `Headline ${lang}`,
  teaser: `Teaser ${lang}`,
  url: `https://example.com/${lang}/a`,
  imageUrl: `https://example.com/${lang}.jpg`,
  publishedAt: '2026-12-10T12:00:00Z',
  sectionName: `Section ${lang}`,
});

describe('listArticles', () => {
  it('asks for the first page of all sections with no arguments', async () => {
    const { client, rpc } = fakeClient(ok([]));
    expect(await listArticles(client)).toEqual(ok({ items: [], nextCursor: null }));
    expect(rpc).toHaveBeenCalledWith('list_articles', {});
  });

  it('passes the section and cursor, and shapes the rows in server order', async () => {
    const { client, rpc } = fakeClient(
      ok([
        row('a1'),
        row('a2', { teaser: null, author: null, image_url: null, next_cursor: 'c2' }),
      ]),
    );
    const res = await listArticles(client, 'news', 'c1');
    expect(rpc).toHaveBeenCalledWith('list_articles', { section: 'news', cursor: 'c1' });
    expect(res).toEqual(
      ok({
        items: [
          {
            id: 'a1',
            postId: 'post-a1',
            sourceKey: 'jou_jordi',
            headline: 'Headline a1',
            teaser: 'A teaser.',
            author: 'A Writer',
            publishedAt: '2026-12-10T12:00:00Z',
            imageUrl: 'https://example.com/i.jpg',
            section: 'news',
            url: 'https://example.com/a/a1',
            versions: {},
          },
          {
            id: 'a2',
            postId: 'post-a2',
            sourceKey: 'jou_jordi',
            headline: 'Headline a2',
            teaser: null,
            author: null,
            publishedAt: '2026-12-10T12:00:00Z',
            imageUrl: null,
            section: 'news',
            url: 'https://example.com/a/a2',
            versions: {},
          },
        ],
        nextCursor: 'c2',
      }),
    );
  });

  it('reads each version, with null for what it lacks', async () => {
    const bare = {
      headline: 'H',
      url: 'https://example.com/h',
      published_at: '2026-12-11T12:00:00Z',
    };
    const { client } = fakeClient(ok([row('a1', { versions: { lou: version('lou'), en: bare } })]));
    const res = await listArticles(client);
    expect(res.ok && res.value.items[0]?.versions).toEqual({
      lou: shown('lou'),
      en: {
        headline: 'H',
        teaser: null,
        url: 'https://example.com/h',
        imageUrl: null,
        publishedAt: '2026-12-11T12:00:00Z',
        sectionName: null,
      },
    });
  });

  it('leaves out a version it cannot show, and keeps the article', async () => {
    const versions = {
      en: version('en'),
      de: version('de'),
      fr: version('fr', { url: 'javascript:alert(1)' }),
      es: version('es', { headline: ' ' }),
      lou: 'text',
    };
    const { client } = fakeClient(ok([row('a1', { versions })]));
    const res = await listArticles(client);
    expect(res.ok && res.value.items.map((a) => a.versions)).toEqual([{ en: shown('en') }]);
  });

  it.each([undefined, null, 'text', 3, []])(
    'has no versions when the server sends %p',
    async (versions) => {
      const res = await listArticles(fakeClient(ok([row('a1', { versions })])).client);
      expect(res.ok && res.value.items.map((a) => a.versions)).toEqual([{}]);
    },
  );

  it("keeps a section code this build doesn't know, and drops rows it cannot show", async () => {
    const { client } = fakeClient(
      ok([
        row('a1', { section_code: 'weather' }),
        row('a2', { headline: null }),
        row('a3', { post_id: null }),
        row('a4', { url: 'javascript:alert(1)', next_cursor: 'c4' }),
      ]),
    );
    const res = await listArticles(client);
    expect(res.ok && res.value.items.map((a) => [a.id, a.section])).toEqual([['a1', 'weather']]);
    // The cursor still comes from the last row the server sent.
    expect(res.ok && res.value.nextCursor).toBe('c4');
  });

  it('passes refusals through as codes', async () => {
    const { client } = fakeClient(err('not_active'));
    expect(await listArticles(client)).toEqual(err('not_active'));
  });
});

describe('getSubscribeUrl', () => {
  it('returns the https link', async () => {
    const { client, rpc } = fakeClient(ok('https://example.com/subscribe'));
    expect(await getSubscribeUrl(client)).toEqual(ok('https://example.com/subscribe'));
    expect(rpc).toHaveBeenCalledWith('get_subscribe_url', {});
  });

  it('is not_found when the server has no https link', async () => {
    expect(await getSubscribeUrl(fakeClient(ok(null)).client)).toEqual(err('not_found'));
    expect(await getSubscribeUrl(fakeClient(ok('ftp://x')).client)).toEqual(err('not_found'));
  });

  it('passes refusals through as codes', async () => {
    expect(await getSubscribeUrl(fakeClient(err('unauthenticated')).client)).toEqual(
      err('unauthenticated'),
    );
  });
});

describe('listSections', () => {
  it("keeps the publisher's names and the server's order, codes this build doesn't know too", async () => {
    const { client, rpc } = fakeClient(
      ok([
        {
          section_code: 'recipe',
          name: 'Kitchen',
          names: { lou: 'K lou', en: 'K en' },
          position: 1,
        },
        {
          section_code: 'weather',
          name: 'Sky',
          names: { en: 'S en', de: 'S de', fr: 7 },
          position: 3,
        },
        { section_code: 'news', name: 'Front Page', names: {}, position: null },
        { section_code: 'music', name: ' ', names: {}, position: 9 },
        { section_code: null, name: 'No code', names: {}, position: 10 },
      ]),
    );
    expect(await listSections(client)).toEqual(
      ok([
        { code: 'recipe', name: 'Kitchen', names: { lou: 'K lou', en: 'K en' } },
        { code: 'weather', name: 'Sky', names: { en: 'S en' } },
        { code: 'news', name: 'Front Page', names: {} },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_article_sections', {});
  });

  it("puts an older server's sections, which have no order, in the app's own", async () => {
    const { client } = fakeClient(
      ok([
        { section_code: 'music', name: 'Songs' },
        { section_code: 'news', name: 'Front Page' },
        { section_code: 'weather', name: 'Sky' },
      ]),
    );
    expect(await listSections(client)).toEqual(
      ok([
        { code: 'news', name: 'Front Page', names: {} },
        { code: 'music', name: 'Songs', names: {} },
        { code: 'weather', name: 'Sky', names: {} },
      ]),
    );
  });

  it('passes refusals through as codes', async () => {
    expect(await listSections(fakeClient(err('not_active')).client)).toEqual(err('not_active'));
  });
});

describe('articleFromPreview', () => {
  const preview = {
    headline: 'Headline',
    published_at: '2026-12-10T12:00:00Z',
    image_url: 'https://example.com/i.jpg',
    section: 'press',
    url: 'https://example.com/a/1',
  };

  it("reads the article an article post's preview describes, with null for what it lacks", () => {
    expect(articleFromPreview('p1', 'a1', preview)).toEqual({
      id: 'a1',
      postId: 'p1',
      headline: 'Headline',
      teaser: null,
      author: null,
      publishedAt: '2026-12-10T12:00:00Z',
      imageUrl: 'https://example.com/i.jpg',
      section: 'press',
      url: 'https://example.com/a/1',
      versions: {},
    });
  });

  it("reads the preview's versions as the list's", () => {
    const article = articleFromPreview('p1', 'a1', {
      ...preview,
      versions: { lou: version('lou') },
    });
    expect(article?.versions).toEqual({ lou: shown('lou') });
  });

  it.each([null, 'text', { ...preview, url: 'javascript:alert(1)' }, { ...preview, headline: '' }])(
    'is null for a preview it cannot show: %p',
    (bad) => expect(articleFromPreview('p1', 'a1', bad)).toBeNull(),
  );
});

describe('pickVersion', () => {
  // An article whose first language is `primary`, printed in `langs`.
  const article = (primary: string, langs: string[]): ArticleSummary =>
    articleFromPreview('p1', 'a1', {
      ...version(primary),
      versions: Object.fromEntries(langs.map((l) => [l, version(l)])),
    })!;

  it.each([
    ['lou', 'lou', 'en,lou', 'lou'],
    ['en', 'lou', 'en,lou', 'en'],
    ['fr', 'lou', 'en,lou', 'en'],
    ['es', 'lou', 'en,lou', 'en'],
    ['fr', 'en', 'en,fr,lou', 'fr'],
    ['es', 'en', 'en,es', 'es'],
    ['lou', 'en', 'en', 'en'],
    ['en', 'lou', 'lou', 'lou'],
    ['fr', 'lou', 'lou', 'lou'],
    ['fr', 'es', 'es,lou', 'es'],
  ] as const)(
    'a reader of %s, a story first in %s and printed in %s: %s',
    (reader, primary, langs, want) => {
      expect(pickVersion(article(primary, langs.split(',')), reader)).toEqual({
        ...shown(want),
        language: want,
      });
    },
  );

  it('is the article itself, in an unnamed language, when two versions share its link', () => {
    const url = 'https://example.com/shared';
    const story = articleFromPreview('p1', 'a1', {
      ...version('lou', { url }),
      versions: { es: version('es', { url }), lou: version('lou', { url }) },
    })!;
    const { sectionName: _, ...own } = shown('lou');
    expect(pickVersion(story, 'fr')).toEqual({ ...own, url, sectionName: null, language: null });
    expect(pickVersion(story, 'es')).toEqual({ ...shown('es'), url, language: 'es' });
  });

  it('is the article itself, in an unnamed language, when it has no versions', () => {
    expect(pickVersion(article('en', []), 'lou')).toEqual({
      ...shown('en'),
      sectionName: null,
      language: null,
    });
  });
});
