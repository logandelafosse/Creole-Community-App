import { err, ok, type Client } from '@kv/kernel';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { getTimeline, useTimeline } from '../index';

// The server's page size; only the fixtures need it.
const PAGE = 20;

const row = (id: string, over: Record<string, unknown> = {}) => ({
  post_id: id,
  author_actor_id: 'a1',
  author_kind: 'member',
  author_name: 'Ada',
  author_avatar_media_id: null,
  author_hidden: false,
  text: `Post ${id}`,
  photo_media_ids: [],
  link_url: null,
  group_id: null,
  content_language: 'en',
  state: 'published',
  subject_type: null,
  subject_id: null,
  subject_preview: null,
  created_at: '2026-12-10T11:00:00Z',
  edited_at: null,
  mine: false,
  comment_count: 2,
  reaction_counts: { like: 3 },
  my_reaction: 'like',
  next_cursor: null as string | null,
  ...over,
});

// `n` rows from p<from>; the server puts a cursor on the last row only when
// another page follows.
const rows = (n: number, from = 0, more = false) =>
  Array.from({ length: n }, (_, i) =>
    row(`p${from + i}`, more && i === n - 1 ? { next_cursor: `c-p${from + i}` } : {}),
  );

type Rpc = jest.Mock<Promise<unknown>, [string, Record<string, unknown>]>;

function fakeClient(...results: unknown[]) {
  const rpc: Rpc = jest.fn(async (_name: string, _args: Record<string, unknown>) =>
    results.length ? results.shift() : ok([]),
  );
  return { client: { rpc } as unknown as Client, rpc };
}

describe('getTimeline', () => {
  it('asks for a timeline and shapes each item with its author, counts and my reaction', async () => {
    const { client, rpc } = fakeClient(ok([row('p1')]));
    const res = await getTimeline(client, 'everyone');
    expect(rpc).toHaveBeenCalledWith('get_timeline', { kind: 'everyone' });
    expect(res).toEqual(
      ok({
        items: [
          {
            id: 'p1',
            authorActorId: 'a1',
            author: {
              actorId: 'a1',
              kind: 'member',
              name: 'Ada',
              avatarMediaId: null,
              hidden: false,
            },
            text: 'Post p1',
            photoMediaIds: [],
            linkUrl: null,
            linkTitle: null,
            groupId: null,
            contentLanguage: 'en',
            state: 'published',
            subject: null,
            createdAt: '2026-12-10T11:00:00Z',
            editedAt: null,
            mine: false,
            commentCount: 2,
            reactions: { like: 3 },
            myReaction: 'like',
          },
        ],
        nextCursor: null,
      }),
    );
  });

  it('sends the id and cursor and carries on from the cursor on the last row', async () => {
    const { client, rpc } = fakeClient(ok(rows(PAGE, 0, true)));
    const res = await getTimeline(client, 'group', 'g1', 'c-prev');
    expect(rpc).toHaveBeenCalledWith('get_timeline', { kind: 'group', id: 'g1', cursor: 'c-prev' });
    expect(res.ok && res.value.nextCursor).toBe(`c-p${PAGE - 1}`);
  });

  it('carries on whenever the server sends a cursor, whatever the page size', async () => {
    const { client } = fakeClient(ok(rows(5, 0, true)));
    const res = await getTimeline(client, 'everyone');
    expect(res.ok && res.value.nextCursor).toBe('c-p4');
  });

  it('ends at a full page that carries no cursor', async () => {
    const { client } = fakeClient(ok(rows(PAGE)));
    const res = await getTimeline(client, 'everyone');
    expect(res.ok && res.value.nextCursor).toBeNull();
  });

  it('keeps the cursor even when the last row is malformed', async () => {
    const page = [...rows(PAGE - 1), row('bad', { post_id: null, next_cursor: 'c-bad' })];
    const { client } = fakeClient(ok(page));
    const res = await getTimeline(client, 'everyone');
    expect(res.ok && res.value).toEqual({
      items: expect.any(Array),
      nextCursor: 'c-bad',
    });
    expect(res.ok && res.value.items).toHaveLength(PAGE - 1);
  });

  it('keeps a page subject and drops malformed rows', async () => {
    const subject = row('s1', {
      author_kind: 'page',
      author_name: 'Source One',
      subject_type: 'article',
      subject_id: 'x1',
      subject_preview: { title: 'T' },
    });
    const { client } = fakeClient(ok([subject, row('bad', { post_id: null })]));
    const res = await getTimeline(client, 'actor', 'page1');
    expect(res.ok && res.value.items).toEqual([
      expect.objectContaining({
        id: 's1',
        author: {
          actorId: 'a1',
          kind: 'page',
          name: 'Source One',
          avatarMediaId: null,
          hidden: false,
        },
        subject: { type: 'article', id: 'x1', preview: { title: 'T' } },
      }),
    ]);
  });

  it('carries the title of a linked page', async () => {
    const link = { link_url: 'https://example.com/a', link_title: 'Gumbo night' };
    const { client } = fakeClient(ok([row('p1', link)]));
    const res = await getTimeline(client, 'everyone');
    expect(res.ok && res.value.items[0]).toMatchObject({
      linkUrl: 'https://example.com/a',
      linkTitle: 'Gumbo night',
    });
  });

  it('marks a hidden author as hidden', async () => {
    const { client } = fakeClient(
      ok([row('p1', { author_name: null, author_hidden: true }), row('p2', { author_name: null })]),
    );
    const res = await getTimeline(client, 'everyone');
    expect(res.ok && res.value.items.map((i) => i.author.hidden)).toEqual([true, false]);
  });

  it('passes refusals through as codes', async () => {
    const { client } = fakeClient(err('private_group'));
    await expect(getTimeline(client, 'group', 'g1')).resolves.toEqual(err('private_group'));
  });
});

describe('useTimeline', () => {
  it('has no more after a full last page without a cursor', async () => {
    const { client, rpc } = fakeClient(ok(rows(PAGE)));
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMore).toBe(false);
    await act(() => result.current.loadMore());
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('loads the first page, then more until a short page', async () => {
    const { client, rpc } = fakeClient(ok(rows(PAGE, 0, true)), ok(rows(2, PAGE)));
    const { result } = await renderHook(() => useTimeline(client, 'following'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toHaveLength(PAGE);
    expect(result.current.hasMore).toBe(true);

    await act(() => result.current.loadMore());
    expect(rpc).toHaveBeenLastCalledWith('get_timeline', {
      kind: 'following',
      cursor: `c-p${PAGE - 1}`,
    });
    expect(result.current.items).toHaveLength(PAGE + 2);
    expect(result.current.hasMore).toBe(false);

    await act(() => result.current.loadMore());
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('refreshes from the top and replaces the items', async () => {
    const { client, rpc } = fakeClient(ok([row('old')]), ok([row('new'), row('old')]));
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.items).toHaveLength(1));

    await act(() => result.current.refresh());
    expect(rpc).toHaveBeenLastCalledWith('get_timeline', { kind: 'everyone' });
    expect(result.current.items.map((i) => i.id)).toEqual(['new', 'old']);
    expect(result.current.refreshing).toBe(false);
  });

  it('changes a loaded post in place until the next refresh', async () => {
    const { client } = fakeClient(ok([row('p1'), row('p2')]), ok([row('p1')]));
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    const before = result.current.items;
    const change = {
      text: 'New words',
      contentLanguage: 'fr',
      state: 'published',
      editedAt: '2026-12-24T12:00:00Z',
    } as const;

    await act(async () => result.current.update('p1', change));
    expect(result.current.items[0]).toEqual({ ...before[0], ...change });
    expect(result.current.items[1]).toBe(before[1]);
    const after = result.current.items;
    await act(async () => result.current.update('not-loaded', change));
    expect(result.current.items).toBe(after);

    await act(() => result.current.refresh());
    expect(result.current.items).toEqual([before[0]]);
  });

  it('keeps a change made while a refresh was out', async () => {
    let answer: (r: unknown) => void = () => undefined;
    const { client } = fakeClient(ok([row('p1')]), new Promise((r) => (answer = r)));
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    let refreshed: Promise<void> = Promise.resolve();
    await act(async () => {
      refreshed = result.current.refresh();
    });
    const change = {
      text: 'New words',
      contentLanguage: 'fr',
      state: 'published',
      editedAt: '2026-12-24T12:00:00Z',
    } as const;
    await act(async () => result.current.update('p1', change));
    await act(async () => result.current.update('p1', { commentCount: 7 }));
    await act(async () => {
      answer(ok([row('p1')]));
      await refreshed;
    });
    expect(result.current.items[0]).toMatchObject({ ...change, commentCount: 7 });
  });

  it('keeps the items and shows the error code when a page fails', async () => {
    const { client } = fakeClient(ok(rows(PAGE, 0, true)), err('network'));
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(() => result.current.loadMore());
    expect(result.current.error).toBe('network');
    expect(result.current.items).toHaveLength(PAGE);
    expect(result.current.hasMore).toBe(true);
  });

  it('says which load failed: the first page, a refresh or more', async () => {
    const { client } = fakeClient(
      err('network'),
      ok(rows(PAGE, 0, true)),
      err('network'),
      err('rate_limited'),
      ok(rows(2, PAGE)),
    );
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.failed).toBe('first'));
    expect(result.current.items).toEqual([]);

    await act(() => result.current.refresh());
    expect(result.current.failed).toBeNull();
    expect(result.current.items).toHaveLength(PAGE);

    // A failed refresh keeps the items and the cursor.
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ failed: 'refresh', error: 'network', hasMore: true });
    expect(result.current.items).toHaveLength(PAGE);

    await act(() => result.current.loadMore());
    expect(result.current).toMatchObject({ failed: 'more', error: 'rate_limited' });

    // Trying more again appends and clears the error.
    await act(() => result.current.loadMore());
    expect(result.current).toMatchObject({ failed: null, error: null, hasMore: false });
    expect(result.current.items).toHaveLength(PAGE + 2);
  });

  it('more that loads after a failed refresh keeps the refresh error until a refresh works', async () => {
    const { client } = fakeClient(
      ok(rows(PAGE, 0, true)),
      err('network'),
      ok(rows(2, PAGE)),
      ok(rows(PAGE, 0, true)),
    );
    const { result } = await renderHook(() => useTimeline(client, 'everyone'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ failed: 'refresh', error: 'network' });

    await act(() => result.current.loadMore());
    expect(result.current.items).toHaveLength(PAGE + 2);
    expect(result.current).toMatchObject({ failed: 'refresh', error: 'network' });

    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ failed: null, error: null });
  });

  it('a timeline switch while more is loading keeps each timeline to its own items and cursor', async () => {
    let answerMore: (v: unknown) => void = () => {};
    const rpc: Rpc = jest.fn((_name: string, args: Record<string, unknown>) => {
      if (args.kind === 'everyone' && !args.cursor) return Promise.resolve(ok(rows(PAGE, 0, true)));
      if (args.kind === 'everyone') return new Promise((resolve) => (answerMore = resolve));
      if (!args.cursor) return Promise.resolve(ok([row('f1', { next_cursor: 'c-f1' })]));
      return Promise.resolve(ok([row('f2')]));
    });
    const client = { rpc } as unknown as Client;
    const { result, rerender } = await renderHook(
      ({ kind }: { kind: 'everyone' | 'following' }) => useTimeline(client, kind),
      { initialProps: { kind: 'everyone' } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(PAGE));
    let more: Promise<void> = Promise.resolve();
    await act(async () => {
      more = result.current.loadMore();
    });
    await rerender({ kind: 'following' });
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['f1']));

    await act(async () => {
      answerMore(ok(rows(2, PAGE)));
      await more;
    });
    expect(result.current.items.map((i) => i.id)).toEqual(['f1']);

    // More on Following uses Following's cursor, not the dropped Everyone one.
    await act(() => result.current.loadMore());
    expect(rpc).toHaveBeenLastCalledWith('get_timeline', { kind: 'following', cursor: 'c-f1' });
    expect(result.current.items.map((i) => i.id)).toEqual(['f1', 'f2']);
  });

  it('starts again for a new timeline and ignores the old answer', async () => {
    let answer: (v: unknown) => void = () => {};
    const rpc: Rpc = jest.fn((_name: string, args: Record<string, unknown>) =>
      args.id === 'g1'
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve(ok([row('g2post')])),
    );
    const client = { rpc } as unknown as Client;
    const { result, rerender } = await renderHook(
      ({ id }: { id: string }) => useTimeline(client, 'group', id),
      { initialProps: { id: 'g1' } },
    );
    expect(result.current.loading).toBe(true);
    await rerender({ id: 'g2' });
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['g2post']));

    await act(async () => answer(ok([row('g1post')])));
    expect(result.current.items.map((i) => i.id)).toEqual(['g2post']);
  });
});
