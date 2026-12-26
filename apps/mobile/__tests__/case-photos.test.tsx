import { ok, type Client } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { clearAvatarCache } from '@/media/avatars';
import { clearPostPhotoCache } from '@/media/postPhotos';
import { CasePhotos } from '@/moderation/CasePhotos';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

const ROWS = [
  { media_id: 'p1', purpose: 'post', bucket: 'posts', path: 'a/p1', width: 810, height: 1080 },
  { media_id: 'face', purpose: 'avatar', bucket: 'media', path: 'a/face', width: 500, height: 500 },
];

function fakeClient() {
  const signedUrls = jest.fn(async (_bucket: string, paths: string[]) =>
    ok(paths.map((p) => `https://signed/${p}`)),
  );
  const view = async (_name: string, build: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = { in: (_c: string, v: string[]) => ((ids = v), q), limit: () => q };
    build(q);
    return ok(ROWS.filter((r) => ids.includes(r.media_id)));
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
  });
});
