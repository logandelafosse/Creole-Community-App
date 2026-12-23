// The web build's cover: the picture drawn on a canvas at its own size, each
// cover filled over it, and a new JPEG made from the canvas.
import { err, ok } from '@kv/kernel';
import { color } from '@kv/ui';

import { coverPicture } from '../cover.web';

type Call = [string, ...unknown[]];

function fakeBrowser(natural = { width: 1080, height: 2400 }) {
  const calls: Call[] = [];
  const pen = {
    set fillStyle(v: string) {
      calls.push(['fillStyle', v]);
    },
    drawImage: (...args: unknown[]) => calls.push(['drawImage', ...args.slice(1)]),
    fillRect: (...args: unknown[]) => calls.push(['fillRect', ...args]),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => pen,
    toBlob: (done: (b: Blob | null) => void, type: string) => {
      calls.push(['toBlob', type, canvas.width, canvas.height]);
      done({} as Blob);
    },
  };
  const g = globalThis as Record<string, unknown>;
  g.Image = class {
    src = '';
    naturalWidth = natural.width;
    naturalHeight = natural.height;
    decode = async () => undefined;
  };
  g.document = { createElement: () => canvas };
  jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:covered');
  return calls;
}

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  delete g.Image;
  delete g.document;
});

test('fills every cover over the picture at its own size, and gives a new JPEG', async () => {
  const calls = fakeBrowser();
  const done = await coverPicture({
    view: null,
    uri: 'blob:shot',
    size: { width: 1080, height: 2400 },
    boxes: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.25 }],
  });
  expect(done).toEqual(ok('blob:covered'));
  expect(calls).toEqual([
    ['drawImage', 0, 0],
    ['fillStyle', color('foreground')],
    ['fillRect', 108, 240, 540, 600],
    ['toBlob', 'image/jpeg', 1080, 2400],
  ]);
});

test('a picture that cannot be read is unreadable_image', async () => {
  fakeBrowser();
  (globalThis as Record<string, unknown>).Image = class {
    decode = async () => {
      throw new Error('gone');
    };
  };
  expect(
    await coverPicture({ view: null, uri: 'blob:gone', size: { width: 1, height: 1 }, boxes: [] }),
  ).toEqual(err('unreadable_image'));
});

test('a cover of a cover frees the address it replaces, never one it did not make', async () => {
  fakeBrowser();
  jest
    .spyOn(URL, 'createObjectURL')
    .mockReturnValueOnce('blob:first')
    .mockReturnValueOnce('blob:second');
  const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const size = { width: 1080, height: 2400 };
  const boxes = [{ x: 0.1, y: 0.1, width: 0.5, height: 0.25 }];
  expect(await coverPicture({ view: null, uri: 'blob:picked', size, boxes })).toEqual(
    ok('blob:first'),
  );
  // The picked picture is not this module's to free.
  expect(revoke).not.toHaveBeenCalled();
  expect(await coverPicture({ view: null, uri: 'blob:first', size, boxes })).toEqual(
    ok('blob:second'),
  );
  expect(revoke.mock.calls).toEqual([['blob:first']]);
});
