import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { clearAvatarCache, retryFailedMedia, useMediaUrls, usePhotoShapes } from '@/media/avatars';

type Row = { media_id: string; purpose: string; bucket: string; path: string };
const media = (id: string): Row => ({
  media_id: id,
  purpose: 'post',
  bucket: 'media',
  path: `p/${id}`,
});

// A client whose media view records the ids each read asked for.
function fakeClient(answer: (ids: string[]) => Result<Row[]> | Promise<Result<Row[]>>) {
  const reads: string[][] = [];
  const view = jest.fn(async (_name: string, build: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = {
      in: (_c: string, values: string[]) => ((ids = [...values]), q),
      eq: (_c: string, value: string) => ((ids = [value]), q),
      limit: () => q,
    };
    build(q);
    reads.push(ids);
    return answer(ids);
  });
  const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
  return { client: { view, storage } as unknown as Client, reads };
}

beforeEach(() => clearAvatarCache());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('media links', () => {
  test('rows that ask at once share one read, and one id is asked for once', async () => {
    const { client, reads } = fakeClient((ids) => ok(ids.map(media)));
    function Probe({ ids, size }: { ids: string[]; size: 'feed' | 'thumb' }) {
      const url = useMediaUrls(client, ids, size);
      return <Text>{ids.map((id) => url(id) ?? '-').join(' ')}</Text>;
    }
    await render(
      <>
        <Probe ids={['m1', 'm2']} size="feed" />
        <Probe ids={['m2', 'm3']} size="thumb" />
      </>,
    );
    expect(
      await screen.findByText('https://cdn/p/m2/thumb.jpg https://cdn/p/m3/thumb.jpg'),
    ).toBeTruthy();
    expect(screen.getByText('https://cdn/p/m1/feed.jpg https://cdn/p/m2/feed.jpg')).toBeTruthy();
    expect(reads).toEqual([['m1', 'm2', 'm3']]);

    // Known photos need no read, at any size.
    const again = await renderHook(() => useMediaUrls(client, ['m1'], 'thumb'));
    expect(again.result.current('m1')).toBe('https://cdn/p/m1/thumb.jpg');
    expect(reads).toHaveLength(1);
  });

  test('an id already being read is not read again', async () => {
    let answer: (r: Result<Row[]>) => void = () => undefined;
    const { client, reads } = fakeClient(() => new Promise((resolve) => (answer = resolve)));
    const first = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(reads).toHaveLength(1));
    const second = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await act(async () => answer(ok([media('m1')])));
    expect(reads).toHaveLength(1);
    expect(first.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg');
    expect(second.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg');
  });

  test('a failed id waits a short while before it is asked for again', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let fail = true;
    const { client, reads } = fakeClient((ids) => (fail ? err('network') : ok(ids.map(media))));
    const first = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(reads).toHaveLength(1));
    await first.unmount();

    fail = false;
    const second = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    expect(second.result.current('m1')).toBeNull();
    expect(reads).toHaveLength(1);
    await second.unmount();

    now += 60_000;
    const third = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(third.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg'));
    expect(reads).toHaveLength(2);
  });

  test('many ids are read 50 at a time; an id the view leaves out gets no link and waits', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`);
    const { client, reads } = fakeClient((asked) =>
      ok(asked.filter((id) => id !== 'm7').map(media)),
    );
    const hook = await renderHook(() => useMediaUrls(client, ids, 'feed'));
    await waitFor(() => expect(hook.result.current('m119')).toBe('https://cdn/p/m119/feed.jpg'));
    expect(reads.map((r) => r.length)).toEqual([50, 50, 20]);
    expect(reads.flat().sort()).toEqual([...ids].sort());
    expect(hook.result.current('m0')).toBe('https://cdn/p/m0/feed.jpg');
    expect(hook.result.current('m7')).toBeNull();

    // The missing one is not asked for again during its pause.
    const again = await renderHook(() => useMediaUrls(client, ['m7'], 'feed'));
    expect(again.result.current('m7')).toBeNull();
    expect(reads).toHaveLength(3);
  });

  test('a row that stays on screen asks again for a failed id once its pause ends', async () => {
    jest.useFakeTimers();
    let fail = true;
    const { client, reads } = fakeClient((ids) => (fail ? err('network') : ok(ids.map(media))));
    const hook = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(reads).toHaveLength(1));
    fail = false;
    await act(async () => {
      jest.advanceTimersByTime(29_000);
    });
    expect(reads).toHaveLength(1);
    await act(async () => {
      jest.advanceTimersByTime(1_500);
    });
    await waitFor(() => expect(hook.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg'));
    expect(reads).toHaveLength(2);
  });

  test('retryFailedMedia asks again at once for failed ids on screen', async () => {
    let fail = true;
    const { client, reads } = fakeClient((ids) => (fail ? err('network') : ok(ids.map(media))));
    const hook = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(reads).toHaveLength(1));
    fail = false;
    await act(async () => retryFailedMedia());
    await waitFor(() => expect(hook.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg'));
    expect(reads).toHaveLength(2);
  });

  test('a read that ends after the cache is cleared is not kept', async () => {
    let answer: (r: Result<Row[]>) => void = () => undefined;
    const { client, reads } = fakeClient(() => new Promise((resolve) => (answer = resolve)));
    const first = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await waitFor(() => expect(reads).toHaveLength(1));
    await first.unmount();
    clearAvatarCache();
    await act(async () => answer(ok([media('m1')])));
    const second = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    expect(second.result.current('m1')).toBeNull();
    await waitFor(() => expect(reads).toHaveLength(2));
  });

  test('a read that ends after its row is gone is kept for the next row', async () => {
    let answer: (r: Result<Row[]>) => void = () => undefined;
    const { client, reads } = fakeClient(() => new Promise((resolve) => (answer = resolve)));
    const gone = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    await gone.unmount();
    await act(async () => answer(ok([media('m1')])));
    const next = await renderHook(() => useMediaUrls(client, ['m1'], 'feed'));
    expect(next.result.current('m1')).toBe('https://cdn/p/m1/feed.jpg');
    expect(reads).toHaveLength(1);
  });

  test("a photo's shape comes with its link, in the same read", async () => {
    const sized = { m1: [810, 1080], m2: [0, 0] } as Record<string, [number, number]>;
    const { client, reads } = fakeClient((ids) =>
      ok(ids.map((id) => ({ ...media(id), width: sized[id]?.[0], height: sized[id]?.[1] }))),
    );
    const hook = await renderHook(() => ({
      url: useMediaUrls(client, ['m1', 'm2'], 'feed'),
      shape: usePhotoShapes(client, ['m1', 'm2']),
    }));
    await waitFor(() => expect(hook.result.current.shape('m1')).toBe(0.75));
    expect(hook.result.current.shape('m2')).toBeNull();
    expect(reads).toEqual([['m1', 'm2']]);
  });
});
