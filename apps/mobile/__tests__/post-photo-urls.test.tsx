import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, render, renderHook, screen } from '@testing-library/react-native';

import { useEffect } from 'react';
import { Text } from 'react-native';

import { clearAvatarCache, retryFailedMedia, useMediaRefs } from '@/media/avatars';
import { clearPostPhotoCache, usePostPhotoUrls } from '@/media/postPhotos';

import { deferred } from '../../../tools/jest/deferred';
import { watchGate } from '../../../tools/jest/watchGate';

const row = (id: string) => ({ media_id: id, purpose: 'post', bucket: 'posts', path: `p/${id}` });

// A client whose media view knows every id and whose storage records each signing request.
function fakeClient(sign?: (paths: string[]) => Promise<Result<(string | null)[]>>) {
  let serial = 0;
  const signedUrls = jest.fn(async (_bucket: string, paths: string[], _seconds: number) => {
    if (sign) return sign(paths);
    serial += 1;
    return ok(paths.map((p) => `https://signed/${serial}/${p}`));
  });
  const publicUrl = jest.fn(() => 'https://public');
  const view = jest.fn(async (_n: string, build: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = { in: (_c: string, v: string[]) => ((ids = v), q), limit: () => q };
    build(q);
    return ok(ids.map(row));
  });
  const client = { view, storage: { signedUrls, publicUrl } } as unknown as Client;
  return { client, signedUrls, publicUrl };
}

const MIN = 60_000;

function Probe({ client, ids }: { client: Client; ids: string[] }) {
  const url = usePostPhotoUrls(client, ids, 'feed');
  return <Text>{ids.map((id) => url(id) ?? '-').join(' ')}</Text>;
}

beforeEach(() => {
  clearAvatarCache();
  clearPostPhotoCache();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('post photo links', () => {
  test('a page of rows signs all its photos in one request, never a public link', async () => {
    const { client, signedUrls, publicUrl } = fakeClient();
    function Row({ ids }: { ids: string[] }) {
      const url = usePostPhotoUrls(client, ids, 'feed');
      return <Text>{ids.map((id) => url(id) ?? '-').join(' ')}</Text>;
    }
    await render(
      <>
        <Row ids={['m1', 'm2']} />
        <Row ids={['m3']} />
      </>,
    );
    expect(await screen.findByText('https://signed/1/p/m3/feed.jpg')).toBeTruthy();
    expect(
      screen.getByText('https://signed/1/p/m1/feed.jpg https://signed/1/p/m2/feed.jpg'),
    ).toBeTruthy();
    expect(signedUrls).toHaveBeenCalledTimes(1);
    expect(signedUrls.mock.calls[0]?.[1]).toEqual([
      'p/m1/feed.jpg',
      'p/m2/feed.jpg',
      'p/m3/feed.jpg',
    ]);
    expect(publicUrl).not.toHaveBeenCalled();
  });

  test('a link already signed is reused', async () => {
    const { client, signedUrls } = fakeClient();
    await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    const again = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    expect(again.result.current('m1')).toBe('https://signed/1/p/m1/feed.jpg');
    expect(signedUrls).toHaveBeenCalledTimes(1);
  });

  test('a link is signed again when it is within 2 minutes of expiring', async () => {
    jest.useFakeTimers();
    const { client, signedUrls } = fakeClient();
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    expect(hook.result.current('m1')).toBe('https://signed/1/p/m1/feed.jpg');

    await act(async () => void jest.advanceTimersByTime(12 * MIN));
    expect(signedUrls).toHaveBeenCalledTimes(1);

    await act(async () => void jest.advanceTimersByTime(1.5 * MIN));
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(hook.result.current('m1')).toBe('https://signed/2/p/m1/feed.jpg');
  });

  test('a result that arrives after the screen closed is dropped', async () => {
    const gate = watchGate('sign');
    const late = deferred<Result<(string | null)[]>>();
    const { client, signedUrls } = fakeClient(() => late.promise);
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);
    await hook.unmount();
    await late.resolve(ok(['https://signed/late']));
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  test('a result for the account that left is dropped when another signs in', async () => {
    const late = deferred<Result<(string | null)[]>>();
    const old = fakeClient(() => late.promise);
    const next = fakeClient();
    const hook = await renderHook(
      ({ client }: { client: Client }) => usePostPhotoUrls(client, ['m1'], 'feed'),
      { initialProps: { client: old.client } },
    );
    await act(async () => undefined);
    // Sign-out clears the caches, then the next account's client takes over.
    clearAvatarCache();
    clearPostPhotoCache();
    await hook.rerender({ client: next.client });
    await act(async () => undefined);
    await late.resolve(ok(['https://signed/old-account']));
    expect(hook.result.current('m1')).toBe('https://signed/1/p/m1/feed.jpg');
    expect(next.signedUrls).toHaveBeenCalledTimes(1);
  });

  test('a photo that could not be signed stays empty while the others show', async () => {
    const { client } = fakeClient(async (paths) => ok([`https://signed/${paths[0]}`, null]));
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1', 'm2'], 'feed'));
    await act(async () => undefined);
    expect(hook.result.current('m1')).toBe('https://signed/p/m1/feed.jpg');
    expect(hook.result.current('m2')).toBeNull();
  });

  test('a failed request leaves every photo empty and is tried again after 30 seconds', async () => {
    jest.useFakeTimers();
    let fail = true;
    const { client, signedUrls } = fakeClient(async (paths) =>
      fail ? err('network') : ok(paths.map((p) => `https://signed/${p}`)),
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1', 'm2'], 'feed'));
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);
    expect(hook.result.current('m1')).toBeNull();
    expect(hook.result.current('m2')).toBeNull();

    await act(async () => void jest.advanceTimersByTime(29_000));
    expect(signedUrls).toHaveBeenCalledTimes(1);

    fail = false;
    await act(async () => void jest.advanceTimersByTime(1_000));
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(hook.result.current('m1')).toBe('https://signed/p/m1/feed.jpg');
    expect(hook.result.current('m2')).toBe('https://signed/p/m2/feed.jpg');
  });

  test('a photo the server will not sign waits 10 minutes and the rest still show', async () => {
    jest.useFakeTimers();
    let allowed = false;
    const { client, signedUrls } = fakeClient(async (paths) =>
      ok(paths.map((p) => (p.includes('m1') && !allowed ? null : `https://signed/${p}`))),
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1', 'm2'], 'feed'));
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);
    expect(hook.result.current('m1')).toBeNull();
    expect(hook.result.current('m2')).toBe('https://signed/p/m2/feed.jpg');

    await act(async () => void jest.advanceTimersByTime(9 * MIN));
    expect(signedUrls).toHaveBeenCalledTimes(1);

    allowed = true;
    await act(async () => void jest.advanceTimersByTime(1 * MIN));
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(signedUrls.mock.calls[1]?.[1]).toEqual(['p/m1/feed.jpg']);
    expect(hook.result.current('m1')).toBe('https://signed/p/m1/feed.jpg');
  });

  test('a pull to refresh asks at once for a photo the server would not sign', async () => {
    jest.useFakeTimers();
    let allowed = false;
    const { client, signedUrls } = fakeClient(async (paths) =>
      ok(paths.map((p) => (allowed ? `https://signed/${p}` : null))),
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);
    allowed = true;
    await act(async () => retryFailedMedia());
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(hook.result.current('m1')).toBe('https://signed/p/m1/feed.jpg');
  });

  test('two rows asking for the same photo in one commit send one request listing it once', async () => {
    const { client, signedUrls } = fakeClient();
    await render(
      <>
        <Probe client={client} ids={['m1']} />
        <Probe client={client} ids={['m1']} />
      </>,
    );
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);
    expect(signedUrls.mock.calls[0]?.[1]).toEqual(['p/m1/feed.jpg']);
    expect(screen.getAllByText('https://signed/1/p/m1/feed.jpg')).toHaveLength(2);
  });

  test('a link still shows while its re-sign is pending', async () => {
    jest.useFakeTimers();
    const pending = deferred<Result<(string | null)[]>>();
    let calls = 0;
    const { client } = fakeClient(async (paths) =>
      ++calls === 1 ? ok(paths.map((p) => `https://signed/first/${p}`)) : pending.promise,
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    await act(async () => void jest.advanceTimersByTime(13.5 * MIN));
    expect(calls).toBe(2);
    await hook.rerender({});
    expect(hook.result.current('m1')).toBe('https://signed/first/p/m1/feed.jpg');
    await act(async () => void pending.resolve(ok(['https://signed/second/p/m1/feed.jpg'])));
    expect(hook.result.current('m1')).toBe('https://signed/second/p/m1/feed.jpg');
  });

  test('a failed re-sign keeps the old link and waits 30 seconds before asking again', async () => {
    jest.useFakeTimers();
    let calls = 0;
    const { client } = fakeClient(async (paths) =>
      ++calls === 1 ? ok(paths.map((p) => `https://signed/first/${p}`)) : err('network'),
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    await act(async () => void jest.advanceTimersByTime(13.5 * MIN));
    expect(calls).toBe(2);
    expect(hook.result.current('m1')).toBe('https://signed/first/p/m1/feed.jpg');
    await act(async () => void jest.advanceTimersByTime(29_000));
    expect(calls).toBe(2);
    await act(async () => void jest.advanceTimersByTime(1_000));
    expect(calls).toBe(3);
  });

  test('a pull to refresh asks at once for photos that failed', async () => {
    jest.useFakeTimers();
    let fail = true;
    const { client, signedUrls } = fakeClient(async (paths) =>
      fail ? err('network') : ok(paths.map((p) => `https://signed/${p}`)),
    );
    const hook = await renderHook(() => usePostPhotoUrls(client, ['m1'], 'feed'));
    await act(async () => undefined);
    expect(signedUrls).toHaveBeenCalledTimes(1);

    fail = false;
    await act(async () => retryFailedMedia());
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(hook.result.current('m1')).toBe('https://signed/p/m1/feed.jpg');
  });

  test('a clear while signing is queued wakes the row, which asks again', async () => {
    const { client, signedUrls } = fakeClient();
    let cleared = false;
    const hook = await renderHook(() => {
      const url = usePostPhotoUrls(client, ['m1'], 'feed');
      const known = useMediaRefs(client, ['m1'])('m1') !== null;
      // Runs after the hook's own effect has queued the photo, before the batch is sent.
      useEffect(() => {
        if (known && !cleared) {
          cleared = true;
          clearPostPhotoCache();
        }
      });
      return url;
    });
    await act(async () => undefined);
    expect(cleared).toBe(true);
    expect(hook.result.current('m1')).toBe('https://signed/1/p/m1/feed.jpg');
    expect(signedUrls).toHaveBeenCalledTimes(1);
  });
});
