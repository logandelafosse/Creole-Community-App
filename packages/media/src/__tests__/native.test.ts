import { err, ok, type Client } from '@kv/kernel';

import { cropPhoto, pickPhoto, preparePhoto, uploadFromDevice } from '../native';

const mockManipulate = jest.fn();
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: (uri: string) => mockManipulate(uri) },
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid-1' }));
const mockLaunch = jest.fn();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (options: unknown) => mockLaunch(options),
}));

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
  it('makes the two sizes screens show as JPEG, keeping the shape', async () => {
    const res = await preparePhoto('file:///pick.heic', 'post');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.value)).toEqual(['thumb', 'feed']);
    expect([res.value.thumb?.width, res.value.feed?.width]).toEqual([240, 1080]);
    expect(res.value.feed?.height).toBe(810);
    expect(Array.from(res.value.feed?.bytes ?? [])).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });

  it('makes only the full size for claim proof', async () => {
    const res = await preparePhoto('file:///pick.jpg', 'claim');
    expect(res.ok && Object.keys(res.value)).toEqual(['full']);
    expect(res.ok && res.value.full?.width).toBe(2048);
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
    expect(upload).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith(
      'register_media',
      expect.objectContaining({ media_id: 'uuid-1', width: 1080, height: 810 }),
    );
  });
});

describe('pickPhoto', () => {
  beforeEach(() => mockLaunch.mockReset());

  it('offers a square crop for an avatar and never asks for location data', async () => {
    mockLaunch.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///a.jpg' }] });
    await expect(pickPhoto('avatar')).resolves.toEqual(ok('file:///a.jpg'));
    expect(mockLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ allowsEditing: true, aspect: [1, 1], exif: false }),
    );
  });

  it('crops nothing for a post photo', async () => {
    mockLaunch.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///p.jpg' }] });
    await pickPhoto('post');
    expect(mockLaunch).toHaveBeenCalledWith(expect.objectContaining({ allowsEditing: false }));
  });

  it('is null when the picker is closed', async () => {
    mockLaunch.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickPhoto('avatar')).resolves.toEqual(ok(null));
  });

  it('reports a picker failure as an unreadable image', async () => {
    mockLaunch.mockRejectedValue(new Error('boom'));
    await expect(pickPhoto('avatar')).resolves.toEqual(err('unreadable_image'));
  });
});

describe('cropPhoto', () => {
  test('crops to the pixels given and saves a new JPEG file', async () => {
    const crop = jest.fn();
    const saveAsync = jest.fn(async () => ({
      uri: 'file:///cropped.jpg',
      width: 540,
      height: 600,
    }));
    const ctx = {
      crop: crop.mockImplementation(() => ctx),
      renderAsync: async () => ({ saveAsync }),
    };
    mockManipulate.mockReturnValueOnce(ctx);
    const rect = { originX: 108, originY: 240, width: 540, height: 600 };
    expect(await cropPhoto('file:///shot.jpg', rect)).toEqual(ok('file:///cropped.jpg'));
    expect(mockManipulate).toHaveBeenCalledWith('file:///shot.jpg');
    expect(crop).toHaveBeenCalledWith(rect);
    expect(saveAsync).toHaveBeenCalledWith(expect.objectContaining({ format: 'jpeg' }));
  });

  test('a picture that cannot be read is unreadable_image', async () => {
    mockManipulate.mockImplementationOnce(() => {
      throw new Error('gone');
    });
    expect(
      await cropPhoto('file:///gone.jpg', { originX: 0, originY: 0, width: 1, height: 1 }),
    ).toEqual(err('unreadable_image'));
  });
});
