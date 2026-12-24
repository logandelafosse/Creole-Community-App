// Media: platform-neutral entry. Photos go up in the sizes a screen shows with their
// metadata (location, camera, time) removed, then get registered with the
// server. Only this module touches Storage; other modules keep a media id and
// ask here for its link.
import { err, ok, type Client, type Result } from '@kv/kernel';

export type MediaPurpose = 'avatar' | 'post' | 'group' | 'claim' | 'feedback';
export type MediaSize = 'thumb' | 'feed' | 'full';
export type MediaBucket = 'media' | 'claims' | 'posts' | 'feedback';

/** Longest side in pixels for each size. A smaller photo is never enlarged. */
export const MEDIA_SIZES: Readonly<Record<MediaSize, number>> = {
  thumb: 240,
  feed: 1080,
  full: 2048,
};

/** Must match `media.max_bytes` on the server. */
export const MAX_BYTES = 10 * 1024 * 1024;

export type PreparedImage = { bytes: Uint8Array; width: number; height: number };

/** A photo resized on the device, in the sizes `sizesFor` its purpose. */
export type PreparedPhoto = Partial<Record<MediaSize, PreparedImage>>;

export type MediaRef = {
  id: string;
  purpose: MediaPurpose;
  bucket: MediaBucket;
  /** Folder of the files: <account>/<media id>. */
  path: string;
  width: number;
  height: number;
};

export function bucketFor(purpose: MediaPurpose): MediaBucket {
  if (purpose === 'claim') return 'claims';
  if (purpose === 'post') return 'posts';
  if (purpose === 'feedback') return 'feedback';
  return 'media';
}

/**
 * The sizes stored for a purpose, smallest first. Claim proof and feedback
 * screenshots are read closely, so they keep `full`. No screen shows other photos
 * above `feed`, so they have no `full` (some uploaded before 0088 do).
 */
export function sizesFor(purpose: MediaPurpose): MediaSize[] {
  return purpose === 'claim' || purpose === 'feedback' ? ['full'] : ['thumb', 'feed'];
}

/** Width and height that fit `longest` on the longer side, keeping the shape. */
export function fitWithin(width: number, height: number, longest: number) {
  const scale = Math.min(1, longest / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// JPEG metadata ------------------------------------------------------------------

const APP0 = 0xe0;
const APP14 = 0xee;
const SOS = 0xda;
const EOI = 0xd9;
const COM = 0xfe;

/** Markers with no length field: TEM and the restart markers. */
const standalone = (marker: number) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);

/** APPn and comment segments carry EXIF, GPS, XMP, maker notes and text. */
function isMetadata(marker: number, bytes: Uint8Array, start: number): boolean {
  if (marker === COM) return true;
  if (marker < 0xe1 || marker > 0xef) return false;
  // Keep Adobe's APP14 colour flag: some decoders need it and it holds no data about the photo.
  if (marker === APP14) {
    const tag = String.fromCharCode(...bytes.subarray(start + 4, start + 9));
    return tag !== 'Adobe';
  }
  return true;
}

/**
 * Returns the JPEG without metadata: every APP1–APP15 segment except Adobe's
 * colour flag, every comment, and anything after the end of the image (where
 * some phones append motion clips). The picture data is copied unchanged.
 */
export function stripJpegMetadata(bytes: Uint8Array): Result<Uint8Array> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return err('not_jpeg');
  const out = new Uint8Array(bytes.length);
  out.set([0xff, 0xd8]);
  let size = 2;
  const copy = (from: number, to: number) => {
    out.set(bytes.subarray(from, to), size);
    size += to - from;
  };

  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return err('invalid');
    let marker = bytes[i + 1] ?? 0;
    // Fill bytes: any number of 0xFF before a marker.
    while (marker === 0xff) {
      i += 1;
      marker = bytes[i + 1] ?? 0;
    }
    if (marker === EOI) {
      copy(i, i + 2);
      return ok(out.slice(0, size));
    }
    if (standalone(marker)) {
      copy(i, i + 2);
      i += 2;
      continue;
    }
    if (i + 4 > bytes.length) return err('invalid');
    const end = i + 2 + (((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0));
    if (end > bytes.length || end < i + 4) return err('invalid');
    if (marker === APP0 || !isMetadata(marker, bytes, i)) copy(i, end);
    i = end;

    if (marker === SOS) {
      // Picture data runs to the next marker that is not a stuffed 0xFF00 or a restart.
      let j = i;
      while (j + 1 < bytes.length) {
        const next = bytes[j + 1] ?? 0;
        if (bytes[j] === 0xff && next !== 0x00 && !standalone(next) && next !== 0xff) break;
        j += 1;
      }
      if (j + 1 >= bytes.length) return err('invalid');
      copy(i, j);
      i = j;
    }
  }
  return err('invalid');
}

/** Decodes base64 (the image tools return files that way). */
export function decodeBase64(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let n = 0;
  for (const ch of clean) {
    value = (value << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

// Upload and links -----------------------------------------------------------------

async function signedInAccount(client: Client): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Uploads a prepared photo and registers it. Returns the new media id, or a
 * code: `unauthenticated`, `invalid` (a size is missing), `not_jpeg`,
 * `too_large`, `upload_failed`, `forbidden`, `network`, or a server code such
 * as `not_active`.
 */
export async function uploadPhoto(
  client: Client,
  purpose: MediaPurpose,
  photo: PreparedPhoto,
  newId: () => string,
): Promise<Result<string>> {
  const account = await signedInAccount(client);
  if (!account) return err('unauthenticated');

  const files: [MediaSize, Uint8Array][] = [];
  let largest: PreparedImage | undefined;
  for (const size of sizesFor(purpose)) {
    const image = photo[size];
    if (!image) return err('invalid');
    const clean = stripJpegMetadata(image.bytes);
    if (!clean.ok) return clean;
    if (clean.value.length > MAX_BYTES) return err('too_large');
    files.push([size, clean.value]);
    largest = { ...image, bytes: clean.value };
  }
  if (!largest) return err('invalid');

  const id = newId();
  const folder = `${account}/${id}`;
  const bucket = bucketFor(purpose);
  for (const [size, bytes] of files) {
    const sent = await client.storage.upload(bucket, `${folder}/${size}.jpg`, bytes, 'image/jpeg');
    if (!sent.ok) return sent;
  }

  const registered = await client.rpc('register_media', {
    media_id: id,
    purpose,
    width: largest.width,
    height: largest.height,
    bytes: largest.bytes.length,
  });
  return registered.ok ? ok(id) : registered;
}

/**
 * Link to one size of a photo in the public bucket. Post photos, claim proof and
 * feedback screenshots have no public link.
 */
export function mediaUrl(client: Client, media: MediaRef, size: MediaSize): string | null {
  if (media.bucket !== 'media') return null;
  return client.storage.publicUrl('media', `${media.path}/${size}.jpg`);
}

/** Short-lived on purpose: it limits how long a link works after its post is hidden. */
export const POST_PHOTO_LINK_SECONDS = 15 * 60;

/**
 * Short-lived links to one size of many post photos: one request per bucket
 * (each photo is signed from its own), answered in the order asked. Only post
 * photos are signed: any other purpose (claim proof, avatars) is null with no
 * request, and so is a photo that could not be signed.
 */
export async function signedPhotoUrls(
  client: Client,
  photos: readonly Pick<MediaRef, 'bucket' | 'path' | 'purpose'>[],
  size: MediaSize,
): Promise<Result<(string | null)[]>> {
  const byBucket = new Map<string, number[]>();
  photos.forEach((photo, i) => {
    if (photo.purpose === 'post')
      byBucket.set(photo.bucket, [...(byBucket.get(photo.bucket) ?? []), i]);
  });
  const links: (string | null)[] = photos.map(() => null);
  for (const [bucket, indexes] of byBucket) {
    const paths = indexes.map((i) => `${photos[i]?.path}/${size}.jpg`);
    const signed = await client.storage.signedUrls(bucket, paths, POST_PHOTO_LINK_SECONDS);
    if (!signed.ok) return signed;
    indexes.forEach((photoIndex, n) => (links[photoIndex] = signed.value[n] ?? null));
  }
  return ok(links);
}

/** Short-lived link to claim proof, for its owner and moderators. */
export function claimProofUrl(client: Client, media: MediaRef, seconds = 300) {
  return client.storage.signedUrl('claims', `${media.path}/full.jpg`, seconds);
}

const PURPOSES: readonly string[] = ['avatar', 'post', 'group', 'claim', 'feedback'];
const BUCKETS: readonly string[] = ['media', 'claims', 'posts', 'feedback'];

type MediaRow = {
  media_id: string | null;
  purpose: string | null;
  bucket: string | null;
  path: string | null;
  width: number | null;
  height: number | null;
};

function refFromRow(row: Partial<MediaRow> | undefined): MediaRef | null {
  if (!row?.media_id || !row.path || !row.purpose || !PURPOSES.includes(row.purpose)) return null;
  return {
    id: row.media_id,
    purpose: row.purpose as MediaPurpose,
    bucket: BUCKETS.includes(row.bucket ?? '') ? (row.bucket as MediaBucket) : 'media',
    path: row.path,
    width: row.width ?? 0,
    height: row.height ?? 0,
  };
}

/** Photo details by id. `not_found` when it does not exist or is not visible. */
export async function getMedia(client: Client, mediaId: string): Promise<Result<MediaRef>> {
  const rows = await client.view('media_view', (q) => q.eq('media_id', mediaId).limit(1));
  if (!rows.ok) return rows;
  const ref = refFromRow(rows.value[0]);
  return ref ? ok(ref) : err('not_found');
}

/**
 * Details of several photos in one read, for a list of posts or people. Ids
 * that do not exist or are not visible are left out of the answer.
 */
export async function getMediaMany(
  client: Client,
  mediaIds: readonly string[],
): Promise<Result<MediaRef[]>> {
  const ids = [...new Set(mediaIds)];
  if (ids.length === 0) return ok([]);
  const rows = await client.view('media_view', (q) => q.in('media_id', ids).limit(ids.length));
  if (!rows.ok) return rows;
  return ok(rows.value.flatMap((row) => refFromRow(row) ?? []));
}
