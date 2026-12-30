import { err, ok, type Client } from '@kv/kernel';

import { getResource, listLearningResources, resourceFormat, searchResources } from '../index';

type Rpc = jest.Mock<Promise<unknown>, [string, Record<string, unknown>]>;

function fakeClient(result: unknown) {
  const rpc: Rpc = jest.fn(async (_name: string, _args: Record<string, unknown>) => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: string, over: Record<string, unknown> = {}) => ({
  resource_id: id,
  type_code: 'book',
  title: `Title ${id}`,
  description: 'A description.',
  url: `https://example.com/r/${id}`,
  image_url: 'https://example.com/i.jpg',
  post_id: `post-${id}`,
  languages: ['kouri_vini'],
  next_cursor: null,
  ...over,
});

const shaped = (id: string) => ({
  id,
  type: 'book',
  languages: ['kouri_vini'],
  title: `Title ${id}`,
  description: 'A description.',
  url: `https://example.com/r/${id}`,
  imageUrl: 'https://example.com/i.jpg',
  postId: `post-${id}`,
});

describe('searchResources', () => {
  it('asks for the first page of everything with no arguments', async () => {
    const { client, rpc } = fakeClient(ok([]));
    expect(await searchResources(client)).toEqual(ok({ items: [], nextCursor: null }));
    expect(rpc).toHaveBeenCalledWith('search_resources', {});
  });

  it('passes type, search and cursor, and shapes rows in server order', async () => {
    const { client, rpc } = fakeClient(ok([row('r1'), row('r2', { next_cursor: 'c2' })]));
    const res = await searchResources(client, { type: 'book', search: 'cafe', cursor: 'c1' });
    expect(rpc).toHaveBeenCalledWith('search_resources', {
      type: 'book',
      search: 'cafe',
      cursor: 'c1',
    });
    expect(res).toEqual(ok({ items: [shaped('r1'), shaped('r2')], nextCursor: 'c2' }));
  });

  it('does not send a blank search', async () => {
    const { client, rpc } = fakeClient(ok([]));
    await searchResources(client, { search: '   ' });
    expect(rpc).toHaveBeenCalledWith('search_resources', {});
  });

  it('drops malformed rows but keeps the cursor of the last row sent', async () => {
    const { client } = fakeClient(
      ok([
        row('r1', { url: 'javascript:alert(1)' }),
        row('r2', { image_url: 'ftp://x', post_id: null, type_code: 'shop', description: null }),
        row('r3', { title: null, next_cursor: 'c3' }),
      ]),
    );
    expect(await searchResources(client)).toEqual(
      ok({
        items: [
          {
            ...shaped('r2'),
            type: null,
            description: null,
            imageUrl: null,
            postId: null,
          },
        ],
        nextCursor: 'c3',
      }),
    );
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('invalid'));
    expect(await searchResources(client, { cursor: 'bad' })).toEqual(err('invalid'));
  });
});

describe('listLearningResources', () => {
  it('asks for the learning list, with a cursor when given', async () => {
    const { client, rpc } = fakeClient(ok([row('r1', { type_code: 'learning' })]));
    const res = await listLearningResources(client, { cursor: 'c1' });
    expect(rpc).toHaveBeenCalledWith('list_learning_resources', { cursor: 'c1' });
    expect(res).toEqual(ok({ items: [{ ...shaped('r1'), type: 'learning' }], nextCursor: null }));
  });
});

describe('getResource', () => {
  it('returns the one resource', async () => {
    const { client, rpc } = fakeClient(ok([row('r1')]));
    expect(await getResource(client, 'r1')).toEqual(ok(shaped('r1')));
    expect(rpc).toHaveBeenCalledWith('get_resource', { resource: 'r1' });
  });

  it('is not_found when no usable row comes back', async () => {
    expect(await getResource(fakeClient(ok([])).client, 'r1')).toEqual(err('not_found'));
    expect(await getResource(fakeClient(ok([row('r1', { url: null })])).client, 'r1')).toEqual(
      err('not_found'),
    );
  });

  it('passes refusals through', async () => {
    expect(await getResource(fakeClient(err('not_found')).client, 'r1')).toEqual(err('not_found'));
  });
});

describe('resourceFormat', () => {
  test.each([
    // The type settles these, wherever they are.
    ['book', 'https://example.com/study.pdf', 'book'],
    ['music', 'https://www.youtube.com/watch?v=x', 'music'],
    ['video', 'https://example.com/programs', 'video'],
    ['podcast', 'https://example.com/show', 'audio'],
    ['podcast', 'https://www.youtube.com/watch?v=x', 'audio'],
    // A learning resource goes by its link.
    ['learning', 'https://www.youtube.com/watch?v=x', 'video'],
    ['learning', 'https://youtu.be/x', 'video'],
    ['learning', 'https://podcasts.apple.com/us/podcast/x/id1', 'audio'],
    ['learning', 'https://example.com/a/Guide.PDF?download=1', 'document'],
    ['learning', 'https://drive.google.com/file/d/x/view', 'document'],
    ['learning', 'https://example.com/?file=x.pdf', 'website'],
    ['learning', 'https://notyoutube.com/x', 'website'],
    ['learning', 'not a link', 'website'],
    // A type this build doesn't know goes by its link too.
    [null, 'https://YouTube.com/x', 'video'],
    [null, 'https://open.spotify.com/show/x', 'audio'],
    [null, 'https://example.com', 'website'],
  ] as const)('%s at %s is %s', (type, url, format) => {
    expect(resourceFormat({ type, url })).toBe(format);
  });
});
