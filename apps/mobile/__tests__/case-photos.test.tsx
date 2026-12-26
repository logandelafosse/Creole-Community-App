import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { clearAvatarCache } from '@/media/avatars';
import { clearPostPhotoCache } from '@/media/postPhotos';
import { CasePhotos } from '@/moderation/CasePhotos';

import { deferred } from '../../../tools/jest/deferred';
import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

const ROWS = [
  { media_id: 'p1', purpose: 'post', bucket: 'posts', path: 'a/p1', width: 810, height: 1080 },
  { media_id: 'face', purpose: 'avatar', bucket: 'media', path: 'a/face', width: 500, height: 500 },
];

const signAll = async (paths: string[]): Promise<Result<(string | null)[]>> =>
  ok(paths.map((p) => `https://signed/${p}`));

function fakeClient({ sign = signAll, rows = async () => ok(ROWS) as Result<typeof ROWS> } = {}) {
  const signedUrls = jest.fn((_bucket: string, paths: string[]) => sign(paths));
  const view = async (_name: string, build: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = { in: (_c: string, v: string[]) => ((ids = v), q), limit: () => q };
    build(q);
    const res = await rows();
    return res.ok ? ok(res.value.filter((r) => ids.includes(r.media_id))) : res;
  };
  const publicUrl = (bucket: string, path: string) => `https://public/${bucket}/${path}`;
  return {
    client: { view, storage: { signedUrls, publicUrl } } as unknown as Client,
    signedUrls,
  };
}

const uriOf = (name: string) => screen.getByRole('image', { name }).props.source.uri;

beforeEach(() => {
  clearAvatarCache();
  clearPostPhotoCache();
});

describe('photos in a moderation case', () => {
  test('stay covered until asked for, one at a time', async () => {
    const { client, signedUrls } = fakeClient();
    const view = await render(<CasePhotos client={client} ids={['p1', 'face']} />);
    await waitFor(() => expect(signedUrls).toHaveBeenCalledWith('posts', ['a/p1/feed.jpg'], 900));
    expect(screen.queryAllByRole('image')).toEqual([]);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Show photo 1 of 2' }));
    expect(uriOf('Photo 1 of 2 in this case')).toBe('https://signed/a/p1/feed.jpg');
    expect(screen.getByRole('button', { name: 'Show photo 2 of 2' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show photo 2 of 2' }));
    expect(uriOf('Photo 2 of 2 in this case')).toBe('https://public/media/a/face/feed.jpg');
  });

  test('a photo that was deleted says so', async () => {
    const { client } = fakeClient();
    await render(<CasePhotos client={client} ids={['gone']} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Show photo 1 of 1' }));
    expect(screen.getByText("This photo can't be shown. It may have been deleted.")).toBeTruthy();
    expect(screen.queryAllByRole('image')).toEqual([]);
    expect(screen.queryByRole('button')).toBeNull();
  });

  const GONE = /It may have been deleted/;
  const FAILED = /This photo couldn't be loaded/;
  const showFirst = () =>
    fireEvent.press(screen.getByRole('button', { name: 'Show photo 1 of 1' }));

  test('a photo the server signs no link for says it may be gone', async () => {
    const { client } = fakeClient({ sign: async (paths) => ok(paths.map(() => null)) });
    await render(<CasePhotos client={client} ids={['p1']} />);
    await showFirst();
    expect(await screen.findByText(GONE)).toBeTruthy();
  });

  test('on a slow connection it is loading until the photo arrives', async () => {
    const details = deferred<Result<typeof ROWS>>();
    const link = deferred<Result<(string | null)[]>>();
    const { client, signedUrls } = fakeClient({
      rows: () => details.promise,
      sign: () => link.promise,
    });
    await render(<CasePhotos client={client} ids={['p1']} />);
    await showFirst();
    const loading = () => {
      expect(screen.getByLabelText('Loading')).toBeTruthy();
      expect(screen.queryByText(GONE)).toBeNull();
      expect(screen.queryByText(FAILED)).toBeNull();
    };
    loading();
    await act(async () => details.resolve(ok(ROWS)));
    expect(signedUrls).toHaveBeenCalledTimes(1);
    loading();
    await act(async () => link.resolve(ok(['https://signed/late'])));
    expect(uriOf('Photo 1 of 1 in this case')).toBe('https://signed/late');
  });

  test.each(['details', 'link'])('a failed request for the %s can be tried again', async (what) => {
    let online = false;
    const { client } = fakeClient({
      rows: async () => (online || what !== 'details' ? ok(ROWS) : err('network')),
      sign: async (paths) => (online ? signAll(paths) : err('network')),
    });
    const view = await render(<CasePhotos client={client} ids={['p1']} />);
    await showFirst();
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByText(GONE)).toBeNull();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    online = true;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(uriOf('Photo 1 of 1 in this case')).toBe('https://signed/a/p1/feed.jpg'),
    );
  });
});
