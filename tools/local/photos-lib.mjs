// Pure helpers for tools/local/photos.mjs (tested in tools/__tests__/local-photos.test.js).

/** Text put in each test photo's metadata, to look for in what the app stored. */
export const CAMERA = 'KV-TEST-CAMERA';

const u16 = (n) => [n >> 8, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const ascii = (s) => [...Buffer.from(s, 'latin1')];

/**
 * The JPEG as a phone saves it: with a camera name, a GPS position and which way up it goes
 * (6: the picture is stored on its side and must be turned to show upright).
 */
export function withPhoneMetadata(jpeg, orientation = 1) {
  const text = [...ascii(CAMERA), 0];
  const main = 8; // offsets count from the TIFF header
  const textAt = main + 2 + 3 * 12 + 4;
  const gps = textAt + text.length + (text.length % 2);
  const latitude = gps + 2 + 2 * 12 + 4;
  const field = (tag, type, count, value) => [...u16(tag), ...u16(type), ...u32(count), ...value];
  const tiff = [
    ...ascii('MM'),
    ...u16(42),
    ...u32(main),
    ...u16(3),
    ...field(0x010f, 2, text.length, u32(textAt)),
    ...field(0x0112, 3, 1, [...u16(orientation), 0, 0]),
    ...field(0x8825, 4, 1, u32(gps)),
    ...u32(0),
    ...text,
    ...(text.length % 2 ? [0] : []),
    ...u16(2),
    ...field(1, 2, 2, [...ascii('N'), 0, 0, 0]),
    ...field(2, 5, 3, u32(latitude)),
    ...u32(0),
    ...[30, 12, 48].flatMap((n) => [...u32(n), ...u32(1)]),
  ];
  const body = [...ascii('Exif'), 0, 0, ...tiff];
  const segment = Buffer.from([0xff, 0xe1, ...u16(body.length + 2), ...body]);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

/** Width, height and whether any metadata is left in a JPEG file. */
export function inspectJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Not a JPEG file.');
  let size = null;
  let metadata = bytes.includes(CAMERA, 0, 'latin1');
  for (let i = 2; i + 4 <= bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1];
    if (marker === 0xda) break;
    if (marker === 0xfe || (marker > 0xe0 && marker <= 0xef && marker !== 0xee)) metadata = true;
    // SOF0 to SOF15, without DHT, JPG and DAC.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      size = { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  if (!size) throw new Error('No size in the JPEG file.');
  return { ...size, metadata };
}

/** The bucket, media id and `<size>.jpg` of an upload's address, or null for any other request. */
export function uploadOf(method, url) {
  if (method !== 'POST') return null;
  const m = /\/storage\/v1\/object\/(media|posts|claims|feedback)\/[^/]+\/([^/]+)\/([^/?]+)/.exec(
    url,
  );
  return m ? { bucket: m[1], id: m[2], file: m[3] } : null;
}
