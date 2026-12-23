// Media: React Native entry. Resizes a photo on the device into the stored
// sizes and uploads it; uploadPhoto removes the metadata before anything leaves.
import type { Client, Result } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import * as Crypto from 'expo-crypto';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import {
  decodeBase64,
  fitWithin,
  MEDIA_SIZES,
  sizesFor,
  uploadPhoto,
  type MediaPurpose,
  type PreparedImage,
  type PreparedPhoto,
} from './index';

export { discardPhotoFiles } from './files';

const QUALITY = 0.82;

async function render(uri: string, width: number, height: number): Promise<PreparedImage> {
  const image = await ImageManipulator.manipulate(uri).resize({ width, height }).renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: QUALITY, base64: true });
  return { bytes: decodeBase64(saved.base64 ?? ''), width: saved.width, height: saved.height };
}

/** Re-encodes a picked photo as JPEG in each size the purpose needs. */
export async function preparePhoto(
  uri: string,
  purpose: MediaPurpose,
): Promise<Result<PreparedPhoto>> {
  try {
    const original = await ImageManipulator.manipulate(uri).renderAsync();
    const photo: Partial<PreparedPhoto> = {};
    for (const size of sizesFor(purpose)) {
      const fit = fitWithin(original.width, original.height, MEDIA_SIZES[size]);
      photo[size] = await render(uri, fit.width, fit.height);
    }
    return photo.full ? ok(photo as PreparedPhoto) : err('invalid');
  } catch {
    return err('unreadable_image');
  }
}

/** Prepares and uploads a photo from the device. Returns the new media id. */
export async function uploadFromDevice(
  client: Client,
  uri: string,
  purpose: MediaPurpose,
): Promise<Result<string>> {
  const prepared = await preparePhoto(uri, purpose);
  if (!prepared.ok) return prepared;
  return uploadPhoto(client, purpose, prepared.value, () => Crypto.randomUUID());
}

/**
 * Opens the system photo picker for one photo. Returns its local address, or
 * null when the person closed the picker. A square crop is offered for avatars.
 */
export async function pickPhoto(purpose: MediaPurpose): Promise<Result<string | null>> {
  try {
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: purpose === 'avatar',
      aspect: purpose === 'avatar' ? [1, 1] : undefined,
      quality: 1,
      exif: false,
    });
    if (picked.canceled) return ok(null);
    const uri = picked.assets[0]?.uri;
    return uri ? ok(uri) : ok(null);
  } catch {
    return err('unreadable_image');
  }
}

/** A part of a photo in its own pixels. */
export type CropRect = { originX: number; originY: number; width: number; height: number };

/** Crops a photo on the device and saves the part as a new JPEG file: its local address. */
export async function cropPhoto(uri: string, rect: CropRect): Promise<Result<string>> {
  try {
    const image = await ImageManipulator.manipulate(uri).crop(rect).renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 1 });
    return ok(saved.uri);
  } catch {
    return err('unreadable_image');
  }
}
