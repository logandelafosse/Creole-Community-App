import { err, ok, type Client } from '@kv/kernel';

import {
  bucketFor,
  decodeBase64,
  fitWithin,
  getMedia,
  getMediaMany,
  mediaUrl,
  POST_PHOTO_LINK_SECONDS,
  sizesFor,
  signedPhotoUrls,
  stripJpegMetadata,
  uploadPhoto,
  type MediaBucket,
  type MediaRef,
  type PreparedPhoto,
} from '../index';

const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ((body.length + 2) >> 8) & 0xff,
  (body.length + 2) & 0xff,
  ...body,
];

// GPS coordinates as an EXIF block would carry them, plus an XMP location.
const GPS = text('Exif\0\0MM\0*GPSLatitude 30.2241 N GPSLongitude 92.0198 W');
const XMP = text('http://ns.adobe.com/xap/1.0/\0<exif:GPSLatitude>30,13.4N</exif:GPSLatitude>');

const APP0 = segment(0xe0, text('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'));
const DQT = segment(0xdb, [0, ...new Array(64).fill(1)]);
const SOF = segment(0xc0, [8, 0, 2, 0, 2, 1, 1, 0x11, 0]);
const SOS = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);
// Picture data with a stuffed 0xFF00 and a restart marker inside.
const SCAN = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

function jpeg(...parts: number[][]) {
  return new Uint8Array([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);
}

const has = (bytes: Uint8Array, needle: string) => String.fromCharCode(...bytes).includes(needle);

describe('stripJpegMetadata', () => {
  const withGps = new Uint8Array([
    ...jpeg(
      APP0,
      segment(0xe1, GPS),
      segment(0xe1, XMP),
      segment(0xe2, text('ICC_PROFILE')),
      segment(0xfe, text('taken at home')),
      DQT,
      SOF,
      SOS,
      SCAN,
    ),
    // A motion clip some phones append after the picture.
    ...text('ftypmp42 GPSLatitude'),
  ]);

  it('removes location, XMP, comments and anything after the picture', () => {
    const res = stripJpegMetadata(withGps);
    expect(res.ok).toBe(true);
    const clean = res.ok ? res.value : new Uint8Array();
    expect(has(clean, 'GPS')).toBe(false);
    expect(has(clean, 'Exif')).toBe(false);
    expect(has(clean, 'taken at home')).toBe(false);
    expect(has(clean, 'ftyp')).toBe(false);
    expect(Array.from(clean)).toEqual(Array.from(jpeg(APP0, DQT, SOF, SOS, SCAN)));
  });

  it('leaves a clean file unchanged', () => {
    const clean = jpeg(APP0, DQT, SOF, SOS, SCAN);
    expect(stripJpegMetadata(clean)).toEqual(ok(clean));
  });

  it('keeps the Adobe colour flag', () => {
    const adobe = segment(0xee, text('Adobe\0\x64\0\0\0\0\x01'));
    const file = jpeg(APP0, adobe, DQT, SOF, SOS, SCAN);
    expect(stripJpegMetadata(file)).toEqual(ok(file));
  });

  it('refuses files that are not JPEG or are cut short', () => {
    expect(stripJpegMetadata(new Uint8Array(text('\x89PNG\r\n')))).toEqual(err('not_jpeg'));
    expect(stripJpegMetadata(jpeg(APP0, DQT).subarray(0, 12))).toEqual(err('invalid'));
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...SOS, 0x12, 0x34]))).toEqual(
      err('invalid'),
    );
  });
});

describe('helpers', () => {
  it('fits a photo inside a size without enlarging it', () => {
    expect(fitWithin(4032, 3024, 1080)).toEqual({ width: 1080, height: 810 });
    expect(fitWithin(3024, 4032, 240)).toEqual({ width: 180, height: 240 });
    expect(fitWithin(600, 400, 2048)).toEqual({ width: 600, height: 400 });
  });

  it('decodes base64', () => {
    expect(Array.from(decodeBase64('/9j/4AAQ'))).toEqual([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(Array.from(decodeBase64('aGk='))).toEqual([0x68, 0x69]);
  });
});

function fakeClient(opts: { session?: string | null; upload?: unknown; rpc?: unknown } = {}) {
  const upload = jest.fn(
    async (_bucket: string, _path: string, _body: Uint8Array, _type: string) =>
      opts.upload ?? ok(null),
  );
  const rpc = jest.fn(async () => opts.rpc ?? ok('m1'));
  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: opts.session === null ? null : { user: { id: opts.session ?? 'acct' } },
        },
      }),
    },
    storage: {
      upload,
      publicUrl: (bucket: string, path: string) => `https://cdn.test/${bucket}/${path}`,
      signedUrl: jest.fn(),
    },
    rpc,
    view: jest.fn(),
  } as unknown as Client;
  return { client, upload, rpc };
}

const image = (width: number, height: number) => ({
  bytes: jpeg(APP0, segment(0xe1, GPS), DQT, SOF, SOS, SCAN),
  width,
  height,
});
const photo: PreparedPhoto = { thumb: image(240, 180), feed: image(1080, 810) };
const proof: PreparedPhoto = { full: image(2048, 1536) };

describe('uploadPhoto', () => {
  it('uploads two clean sizes under the account folder, then registers the larger', async () => {
    const { client, upload, rpc } = fakeClient();
    expect(await uploadPhoto(client, 'post', photo, () => 'm1')).toEqual(ok('m1'));
    expect(upload.mock.calls.map((c) => [c[0], c[1], c[3]])).toEqual([
      ['posts', 'acct/m1/thumb.jpg', 'image/jpeg'],
      ['posts', 'acct/m1/feed.jpg', 'image/jpeg'],
    ]);
    for (const call of upload.mock.calls) {
      expect(has(call[2], 'GPS')).toBe(false);
    }
    expect(rpc).toHaveBeenCalledWith('register_media', {
      media_id: 'm1',
      purpose: 'post',
      width: 1080,
      height: 810,
      bytes: upload.mock.calls[1]?.[2].length,
    });
  });

  it('sends claim proof to the private bucket at full size only', async () => {
    const { client, upload, rpc } = fakeClient();
    await uploadPhoto(client, 'claim', proof, () => 'c1');
    expect(upload.mock.calls.map((c) => [c[0], c[1]])).toEqual([['claims', 'acct/c1/full.jpg']]);
    expect(rpc).toHaveBeenCalledWith(
      'register_media',
      expect.objectContaining({ purpose: 'claim', width: 2048, height: 1536 }),
    );
  });

  it('leaves out a size the purpose does not store', async () => {
    const { client, upload } = fakeClient();
    await uploadPhoto(client, 'avatar', { ...photo, ...proof }, () => 'm1');
    expect(upload.mock.calls.map((c) => c[1])).toEqual(['acct/m1/thumb.jpg', 'acct/m1/feed.jpg']);
  });

  it('sends a feedback screenshot to the private feedback bucket at full size only', async () => {
    const { client, upload, rpc } = fakeClient();
    expect(await uploadPhoto(client, 'feedback', proof, () => 'f1')).toEqual(ok('f1'));
    expect(upload.mock.calls.map((c) => [c[0], c[1]])).toEqual([['feedback', 'acct/f1/full.jpg']]);
    for (const call of upload.mock.calls) {
      expect(has(call[2], 'GPS')).toBe(false);
    }
    expect(rpc).toHaveBeenCalledWith(
      'register_media',
      expect.objectContaining({ purpose: 'feedback' }),
    );
  });

  it('returns a code instead of throwing', async () => {
    expect(
      await uploadPhoto(fakeClient({ session: null }).client, 'post', photo, () => 'x'),
    ).toEqual(err('unauthenticated'));
    expect(await uploadPhoto(fakeClient().client, 'post', proof, () => 'x')).toEqual(
      err('invalid'),
    );
    expect(await uploadPhoto(fakeClient().client, 'claim', photo, () => 'x')).toEqual(
      err('invalid'),
    );
    const small: PreparedPhoto = { thumb: photo.thumb };
    expect(await uploadPhoto(fakeClient().client, 'post', small, () => 'x')).toEqual(
      err('invalid'),
    );
    const png = { ...photo, feed: { ...image(1, 1), bytes: new Uint8Array([0x89, 0x50, 0, 0]) } };
    expect(await uploadPhoto(fakeClient().client, 'post', png, () => 'x')).toEqual(err('not_jpeg'));
    const refused = fakeClient({ upload: err('forbidden') });
    expect(await uploadPhoto(refused.client, 'post', photo, () => 'x')).toEqual(err('forbidden'));
    expect(refused.rpc).not.toHaveBeenCalled();
    const gate = fakeClient({ rpc: err('not_active') });
    expect(await uploadPhoto(gate.client, 'avatar', photo, () => 'x')).toEqual(err('not_active'));
  });
});

describe('links and reads', () => {
  const ref: MediaRef = {
    id: 'm1',
    purpose: 'post',
    bucket: 'posts',
    path: 'acct/m1',
    width: 2048,
    height: 1536,
  };

  it('links each size of a public photo, and never a post photo or claim proof', () => {
    const { client } = fakeClient();
    const avatar: MediaRef = { ...ref, bucket: 'media', purpose: 'avatar' };
    expect(mediaUrl(client, avatar, 'feed')).toBe('https://cdn.test/media/acct/m1/feed.jpg');
    expect(mediaUrl(client, ref, 'feed')).toBeNull();
    expect(mediaUrl(client, { ...ref, bucket: 'claims', purpose: 'claim' }, 'full')).toBeNull();
  });

  it('puts each purpose in its own bucket', () => {
    expect(
      (['avatar', 'post', 'group', 'claim', 'feedback'] as const).map((purpose) =>
        bucketFor(purpose),
      ),
    ).toEqual(['media', 'posts', 'media', 'claims', 'feedback']);
  });

  it('stores claim proof and feedback screenshots at full size, and other photos without it', () => {
    expect(
      (['avatar', 'post', 'group', 'claim', 'feedback'] as const).map((purpose) =>
        sizesFor(purpose),
      ),
    ).toEqual([['thumb', 'feed'], ['thumb', 'feed'], ['thumb', 'feed'], ['full'], ['full']]);
  });

  it('has no public link to a feedback screenshot', () => {
    const { client } = fakeClient();
    expect(
      mediaUrl(client, { ...ref, bucket: 'feedback', purpose: 'feedback' }, 'full'),
    ).toBeNull();
  });

  it("reads a feedback screenshot's details with its own bucket", async () => {
    const row = {
      media_id: 'f1',
      purpose: 'feedback',
      bucket: 'feedback',
      path: 'acct/f1',
      width: 1170,
      height: 2532,
    };
    const query = { eq: jest.fn(), limit: jest.fn() };
    query.eq.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    const view = jest.fn(async (_n: string, build: (q: typeof query) => unknown) => {
      build(query);
      return ok([row]);
    });
    const client = { view } as unknown as Client;
    expect(await getMedia(client, 'f1')).toEqual(
      ok({
        id: 'f1',
        purpose: 'feedback',
        bucket: 'feedback',
        path: 'acct/f1',
        width: 1170,
        height: 2532,
      }),
    );
  });

  it('reads photo details by id', async () => {
    const query = { eq: jest.fn(), limit: jest.fn() };
    query.eq.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    const row = {
      media_id: 'm1',
      purpose: 'post',
      bucket: 'posts',
      path: 'acct/m1',
      width: 2048,
      height: 1536,
    };
    const view = jest
      .fn()
      .mockImplementationOnce(async (_n: string, build: (q: typeof query) => unknown) => {
        build(query);
        return ok([row]);
      })
      .mockResolvedValueOnce(ok([]));
    const client = { view } as unknown as Client;
    expect(await getMedia(client, 'm1')).toEqual(ok(ref));
    expect(query.eq).toHaveBeenCalledWith('media_id', 'm1');
    expect(await getMedia(client, 'nope')).toEqual(err('not_found'));
  });

  it('reads many photos in one query and leaves out the ones it cannot show', async () => {
    const query = { in: jest.fn(), limit: jest.fn() };
    query.in.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    const rows = [
      {
        media_id: 'm1',
        purpose: 'post',
        bucket: 'posts',
        path: 'acct/m1',
        width: 2048,
        height: 1536,
      },
      { media_id: 'm3', purpose: 'unknown', bucket: 'media', path: 'acct/m3' },
    ];
    const view = jest.fn(async (_n: string, build: (q: typeof query) => unknown) => {
      build(query);
      return ok(rows);
    });
    const client = { view } as unknown as Client;
    expect(await getMediaMany(client, ['m1', 'm2', 'm3', 'm1'])).toEqual(ok([ref]));
    expect(view).toHaveBeenCalledTimes(1);
    expect(query.in).toHaveBeenCalledWith('media_id', ['m1', 'm2', 'm3']);
    expect(query.limit).toHaveBeenCalledWith(3);
    expect(await getMediaMany(client, [])).toEqual(ok([]));
    expect(view).toHaveBeenCalledTimes(1);
  });

  it('passes on a failed read of many photos', async () => {
    const client = { view: async () => err('network') } as unknown as Client;
    expect(await getMediaMany(client, ['m1'])).toEqual(err('network'));
  });
});

describe('signedPhotoUrls', () => {
  const photo = (id: string, bucket: MediaBucket = 'posts'): MediaRef => ({
    id,
    purpose: 'post',
    bucket,
    path: `acct/${id}`,
    width: 1,
    height: 1,
  });
  const clientWith = (signedUrls: jest.Mock) => {
    const publicUrl = jest.fn();
    return { client: { storage: { signedUrls, publicUrl } } as unknown as Client, publicUrl };
  };

  it('signs many photos in one request and never makes a public link', async () => {
    const signedUrls = jest.fn(async (_b: string, paths: string[]) =>
      ok(paths.map((p) => `https://signed/${p}`)),
    );
    const { client, publicUrl } = clientWith(signedUrls);
    const res = await signedPhotoUrls(client, [photo('a'), photo('b'), photo('c')], 'feed');
    expect(res).toEqual(ok(['a', 'b', 'c'].map((id) => `https://signed/acct/${id}/feed.jpg`)));
    expect(signedUrls).toHaveBeenCalledTimes(1);
    expect(signedUrls).toHaveBeenCalledWith(
      'posts',
      ['acct/a/feed.jpg', 'acct/b/feed.jpg', 'acct/c/feed.jpg'],
      POST_PHOTO_LINK_SECONDS,
    );
    expect(publicUrl).not.toHaveBeenCalled();
  });

  it("signs from each photo's own bucket, keeping the order asked", async () => {
    const signedUrls = jest.fn(async (b: string, paths: string[]) =>
      ok(paths.map((p) => `https://signed/${b}/${p}`)),
    );
    const { client } = clientWith(signedUrls);
    const res = await signedPhotoUrls(
      client,
      [photo('a'), photo('b', 'media'), photo('c')],
      'thumb',
    );
    expect(signedUrls).toHaveBeenCalledTimes(2);
    expect(res).toEqual(
      ok([
        'https://signed/posts/acct/a/thumb.jpg',
        'https://signed/media/acct/b/thumb.jpg',
        'https://signed/posts/acct/c/thumb.jpg',
      ]),
    );
  });

  it('refuses claim proof and other non-post photos without a request, whatever the bucket', async () => {
    const signedUrls = jest.fn(async (_b: string, paths: string[]) =>
      ok(paths.map((p) => `https://signed/${p}`)),
    );
    const { client } = clientWith(signedUrls);
    const refused: MediaRef[] = [
      { ...photo('a', 'claims'), purpose: 'claim' },
      { ...photo('b'), purpose: 'claim' },
      { ...photo('c'), purpose: 'avatar' },
      { ...photo('d'), purpose: 'group' },
    ];
    expect(await signedPhotoUrls(client, refused, 'full')).toEqual(ok([null, null, null, null]));
    expect(signedUrls).not.toHaveBeenCalled();
    expect(await signedPhotoUrls(client, [refused[0]!, photo('e')], 'full')).toEqual(
      ok([null, 'https://signed/acct/e/full.jpg']),
    );
    expect(signedUrls).toHaveBeenCalledTimes(1);
  });

  it('gives null for a photo that failed and the code when a request fails', async () => {
    const { client } = clientWith(jest.fn(async () => ok(['https://signed/a', null])));
    expect(await signedPhotoUrls(client, [photo('a'), photo('b')], 'feed')).toEqual(
      ok(['https://signed/a', null]),
    );
    const refused = clientWith(jest.fn(async () => err('forbidden')));
    expect(await signedPhotoUrls(refused.client, [photo('a')], 'feed')).toEqual(err('forbidden'));
  });

  it('makes no request for no photos', async () => {
    const signedUrls = jest.fn();
    expect(await signedPhotoUrls(clientWith(signedUrls).client, [], 'feed')).toEqual(ok([]));
    expect(signedUrls).not.toHaveBeenCalled();
  });
});
