import { err, ok, type Client } from '@kv/kernel';

import { preparePhoto, uploadFromDevice } from '../native';

const mockManipulate = jest.fn();
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: (uri: string) => mockManipulate(uri) },
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid-1' }));

// A tiny JPEG (start and end markers only) as the image tools return it.
const TINY = '/9j/2Q==';

type Size = { width: number; height: number };
type Ctx = {
  resize: jest.Mock;
  size: Size;
  renderAsync: jest.Mock;
};

function context(width: number, height: number): Ctx {
  const ctx: Ctx = {
    resize: jest.fn((size: Size) => {
      ctx.size = size;
      return ctx;
    }),
    size: { width, height },
    renderAsync: jest.fn(async () => ({
      width: ctx.size.width,
      height: ctx.size.height,
      saveAsync: jest.fn(async () => ({
        uri: 'file:///out.jpg',
        width: ctx.size.width,
        height: ctx.size.height,
        base64: TINY,
      })),
    })),
  };
  return ctx;
}

beforeEach(() => {
  mockManipulate.mockReset();
  mockManipulate.mockImplementation(() => context(4032, 3024));
});

describe('preparePhoto', () => {
  it('makes the three sizes as JPEG, keeping the shape', async () => {
    const res = await preparePhoto('file:///pick.heic', 'post');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect([res.value.thumb?.width, res.value.feed?.width, res.value.full.width]).toEqual([
      240, 1080, 2048,
    ]);
    expect(res.value.full.height).toBe(1536);
    expect(Array.from(res.value.full.bytes)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });

  it('makes only the full size for claim proof', async () => {
    const res = await preparePhoto('file:///pick.jpg', 'claim');
    expect(res.ok && Object.keys(res.value)).toEqual(['full']);
  });

  it('reports an unreadable image as a code', async () => {
    mockManipulate.mockImplementation(() => {
      throw new Error('cannot decode');
    });
    expect(await preparePhoto('file:///broken', 'post')).toEqual(err('unreadable_image'));
  });
});

describe('uploadFromDevice', () => {
  it('prepares, uploads with a new id and registers', async () => {
    const upload = jest.fn(async () => ok(null));
    const rpc = jest.fn(async () => ok('uuid-1'));
    const client = {
      auth: { getSession: async () => ({ data: { session: { user: { id: 'acct' } } } }) },
      storage: { upload },
      rpc,
    } as unknown as Client;
    expect(await uploadFromDevice(client, 'file:///pick.jpg', 'avatar')).toEqual(ok('uuid-1'));
    expect(upload).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith(
      'register_media',
      expect.objectContaining({ media_id: 'uuid-1' }),
    );
  });
});
