import { err, ok, type Client } from '@kv/kernel';

import { articleFromPreview, getSubscribeUrl, listArticles, listSections } from '../index';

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
          },
        ],
        nextCursor: 'c2',
      }),
    );
  });

  it('reads an unknown section code as none and drops rows it cannot show', async () => {
    const { client } = fakeClient(
      ok([
        row('a1', { section_code: 'weather' }),
        row('a2', { headline: null }),
        row('a3', { post_id: null }),
        row('a4', { url: 'javascript:alert(1)', next_cursor: 'c4' }),
      ]),
    );
    const res = await listArticles(client);
    expect(res.ok && res.value.items.map((a) => [a.id, a.section])).toEqual([['a1', null]]);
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
  it("keeps the source's own names, in the app's section order, for known codes only", async () => {
    const { client, rpc } = fakeClient(
      ok([
        { section_code: 'recipe', name: 'Kitchen' },
        { section_code: 'weather', name: 'Sky' },
        { section_code: 'news', name: 'Front Page' },
        { section_code: 'music', name: ' ' },
      ]),
    );
    expect(await listSections(client)).toEqual(
      ok([
        { code: 'news', name: 'Front Page' },
        { code: 'recipe', name: 'Kitchen' },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_article_sections', {});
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
    });
  });

  it.each([null, 'text', { ...preview, url: 'javascript:alert(1)' }, { ...preview, headline: '' }])(
    'is null for a preview it cannot show: %p',
    (bad) => expect(articleFromPreview('p1', 'a1', bad)).toBeNull(),
  );
});
