// Cover a part, on the web (FB2 spike): the picture is drawn on a canvas at
// its own size, each cover is filled over it, and the canvas becomes a new
// JPEG. No react-native-view-shot here: the web build must not import it.
import { err, ok, type Result } from '@kv/kernel';
import { color } from '@kv/ui';

import { inPixels } from '../screenshots';
import type { CoverTarget } from './cover';

/**
 * The object URLs made here. Covering one of them again replaces it, so it is
 * freed then; the picked picture, or a crop, is not this module's to free.
 */
const made = new Set<string>();

export async function coverPicture({ uri, boxes }: CoverTarget): Promise<Result<string>> {
  try {
    const image = new Image();
    image.src = uri;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const pen = canvas.getContext('2d');
    if (!pen) return err('unreadable_image');
    pen.drawImage(image, 0, 0);
    // The same solid ink the phone draws the covers in.
    pen.fillStyle = color('foreground');
    for (const box of boxes) {
      const p = inPixels(box, canvas);
      pen.fillRect(p.originX, p.originY, p.width, p.height);
    }
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
    if (!blob) return err('unreadable_image');
    const next = URL.createObjectURL(blob);
    made.add(next);
    if (made.delete(uri)) URL.revokeObjectURL(uri);
    return ok(next);
  } catch {
    return err('unreadable_image');
  }
}
