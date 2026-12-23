import { err, ok, type Result } from '@kv/kernel';

import {
  createFeedbackStore,
  dragBox,
  feedbackOwner,
  fitInto,
  inPixels,
  newFeedback,
  submitWithScreenshots,
  uploadScreenshots,
  type Screenshot,
} from '../index';
import { deferred } from '../../../../tools/jest/deferred';
import { fakeClient, idMaker, memberEnv, memoryStorage } from './fakes';

const withShots = (screenshots: Screenshot[]) =>
  newFeedback({ kind: 'problem', text: 'The feed is blank', screenshots }, idMaker());

/** An upload that answers media-1, media-2, … in order, or the codes given for some files. */
function uploader(codes: Record<string, string> = {}) {
  let n = 0;
  return jest.fn(async (uri: string): Promise<Result<string>> => {
    const code = codes[uri];
    if (code) return err(code);
    n += 1;
    return ok(`media-${n}`);
  });
}

describe('uploading screenshots at send time', () => {
  test('uploads each one without a media id, in order, and keeps the ids on the item', async () => {
    const upload = uploader();
    const item = withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg', mediaId: 'old' }]);
    const done = await uploadScreenshots(item, upload);
    expect(upload.mock.calls).toEqual([['file:///a.jpg']]);
    expect(done).toEqual({
      item: {
        ...item,
        screenshots: [
          { uri: 'file:///a.jpg', mediaId: 'media-1' },
          { uri: 'file:///b.jpg', mediaId: 'old' },
        ],
      },
      gone: 0,
      failed: false,
    });
  });

  test('a file that has gone is taken out of the item', async () => {
    const upload = uploader({ 'file:///a.jpg': 'unreadable_image' });
    const item = withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }]);
    const done = await uploadScreenshots(item, upload);
    expect(done.gone).toBe(1);
    expect(done.failed).toBe(false);
    expect(done.item.screenshots).toEqual([{ uri: 'file:///b.jpg', mediaId: 'media-1' }]);
  });

  test('stops at the first failed upload and keeps what is left for the next press', async () => {
    const upload = uploader({ 'file:///a.jpg': 'upload_failed' });
    const item = withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }]);
    const done = await uploadScreenshots(item, upload);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(done).toMatchObject({ gone: 0, failed: true });
    expect(done.item.screenshots).toEqual(item.screenshots);
  });

  test('uploads nothing more once the owner changed', async () => {
    const upload = uploader();
    const done = await uploadScreenshots(
      withShots([{ uri: 'file:///a.jpg' }]),
      upload,
      () => false,
    );
    expect(upload).not.toHaveBeenCalled();
    expect(done.failed).toBe(true);
  });
});

describe('sending feedback with screenshots', () => {
  test('uploads first, keeps the ids on the waiting item, then sends them', async () => {
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient();
    const stored: unknown[] = [];
    invoke.mockImplementationOnce(async () => {
      stored.push(...(await store.list('a1')));
      return ok({ reference: '7KQ-4M2' });
    });
    const item = withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }]);
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      item,
      memberEnv,
      uploader(),
    );
    expect(done.outcome).toEqual({ state: 'sent', reference: '7KQ-4M2', admitted: true });
    expect(done.gone).toBe(0);
    expect(stored).toEqual([
      expect.objectContaining({
        state: 'waiting',
        screenshots: [
          { uri: 'file:///a.jpg', mediaId: 'media-1' },
          { uri: 'file:///b.jpg', mediaId: 'media-2' },
        ],
      }),
    ]);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-1', 'media-2'] });
  });

  test('a failed upload sends nothing and keeps the item waiting with the ids it got', async () => {
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient();
    const item = withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }]);
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      item,
      memberEnv,
      uploader({ 'file:///b.jpg': 'network' }),
    );
    expect(done.outcome).toEqual({ state: 'retry', admitted: false });
    expect(invoke).not.toHaveBeenCalled();
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({
        state: 'waiting',
        screenshots: [{ uri: 'file:///a.jpg', mediaId: 'media-1' }, { uri: 'file:///b.jpg' }],
      }),
    ]);
  });

  test('a screenshot whose file has gone is dropped, with nothing sent, so the member can check first', async () => {
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient();
    const item = withShots([{ uri: 'file:///a.jpg' }]);
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      item,
      memberEnv,
      uploader({ 'file:///a.jpg': 'unreadable_image' }),
    );
    expect(done).toMatchObject({ outcome: { state: 'retry' }, gone: 1 });
    expect(done.item.screenshots).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
    expect(await store.list('a1')).toEqual([expect.objectContaining({ screenshots: [] })]);
  });

  test('an upload that ends after a sign-out sends nothing and keeps nothing', async () => {
    const storage = memoryStorage();
    const store = createFeedbackStore(storage);
    const { client, invoke } = fakeClient();
    const owner = feedbackOwner('a1');
    const pending = deferred<Result<string>>();
    const started = deferred<void>();
    const upload = jest.fn(() => {
      void started.resolve();
      return pending.promise;
    });
    const sending = submitWithScreenshots(
      client,
      store,
      owner,
      withShots([{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }]),
      memberEnv,
      upload,
    );
    await started.promise;
    await store.forget('a1');
    await pending.resolve(ok('media-1'));
    expect((await sending).outcome).toEqual({ state: 'retry', admitted: false });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expect(await store.list('a1')).toEqual([]);
  });

  test('a send answered not_found forgets the uploads; the next press uploads again and sends', async () => {
    // The uploads were removed by media cleanup while the item waited.
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient();
    invoke.mockResolvedValueOnce(err('not_found'));
    const owner = feedbackOwner('a1');
    const upload = uploader();
    const item = withShots([{ uri: 'file:///a.jpg', mediaId: 'old-1' }]);
    const first = await submitWithScreenshots(client, store, owner, item, memberEnv, upload);
    expect(first).toMatchObject({ outcome: { state: 'retry', reupload: true }, gone: 0 });
    expect(first.item.screenshots).toEqual([{ uri: 'file:///a.jpg' }]);
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', screenshots: [{ uri: 'file:///a.jpg' }] }),
    ]);
    expect(upload).not.toHaveBeenCalled();

    const second = await submitWithScreenshots(client, store, owner, first.item, memberEnv, upload);
    expect(second.outcome.state).toBe('sent');
    expect(upload.mock.calls).toEqual([['file:///a.jpg']]);
    expect(invoke.mock.calls[1]?.[1]).toMatchObject({
      idempotency_key: item.key,
      screenshots: ['media-1'],
    });
  });

  test('not_found for a screenshot with no file left drops it with the notice', async () => {
    // A web page reloaded since: the blob: address is gone, only the old id was kept.
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient(err('not_found'));
    const item = withShots([
      { uri: null, mediaId: 'old-1' },
      { uri: 'file:///b.jpg', mediaId: 'old-2' },
    ]);
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      item,
      memberEnv,
      uploader(),
    );
    expect(done.gone).toBe(1);
    expect(done.item.screenshots).toEqual([{ uri: 'file:///b.jpg' }]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('when the phone refuses to keep the item, nothing is uploaded or sent', async () => {
    const storage = memoryStorage();
    storage.setItem = async () => {
      throw new Error('full');
    };
    const store = createFeedbackStore(storage);
    const { client, invoke } = fakeClient();
    const upload = uploader();
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      withShots([{ uri: 'file:///a.jpg' }]),
      memberEnv,
      upload,
    );
    expect(done.outcome).toEqual({ state: 'retry', admitted: false });
    expect(upload).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('without screenshots it sends as before, with no upload', async () => {
    const store = createFeedbackStore(memoryStorage());
    const { client, invoke } = fakeClient();
    const upload = uploader();
    const done = await submitWithScreenshots(
      client,
      store,
      feedbackOwner('a1'),
      withShots([]),
      memberEnv,
      upload,
    );
    expect(done.outcome.state).toBe('sent');
    expect(upload).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

test('fitInto keeps the shape inside the area', () => {
  expect(fitInto({ width: 1080, height: 2400 }, { width: 358, height: 500 })).toEqual({
    width: 225,
    height: 500,
  });
  expect(fitInto({ width: 0, height: 10 }, { width: 10, height: 10 })).toEqual({
    width: 0,
    height: 0,
  });
});

describe('boxes drawn over a picture', () => {
  const shown = { width: 300, height: 600 };

  test('a drag in any direction gives the same box, as parts of the picture', () => {
    const box = { x: 0.1, y: 0.1, width: 0.5, height: 0.25 };
    expect(dragBox({ x: 30, y: 60 }, { x: 180, y: 210 }, shown)).toEqual(box);
    expect(dragBox({ x: 180, y: 210 }, { x: 30, y: 60 }, shown)).toEqual(box);
  });

  test('a drag past the edge stops at the edge; a tap is no box', () => {
    expect(dragBox({ x: -20, y: 300 }, { x: 400, y: 900 }, shown)).toEqual({
      x: 0,
      y: 0.5,
      width: 1,
      height: 0.5,
    });
    expect(dragBox({ x: 10, y: 10 }, { x: 15, y: 40 }, shown)).toBeNull();
  });

  test("in the picture's own pixels a box covers every pixel it touches, inside the picture", () => {
    expect(
      inPixels({ x: 0.1, y: 0.1, width: 0.5, height: 0.25 }, { width: 1080, height: 2400 }),
    ).toEqual({ originX: 108, originY: 240, width: 540, height: 600 });
    expect(
      inPixels({ x: 0.999, y: 0, width: 0.5, height: 1 }, { width: 1000, height: 10 }),
    ).toEqual({
      originX: 999,
      originY: 0,
      width: 1,
      height: 10,
    });
  });
});
