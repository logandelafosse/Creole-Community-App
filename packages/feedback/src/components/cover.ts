// Cover a part, on a phone (FB2 spike): the picture and its covers are drawn
// in one View, and that View is captured to a new JPEG file. The covered
// pixels are gone from the file that is kept; the original is not used again.
// The web build draws on a canvas instead (cover.web.ts).
//
// Resolution: the View is captured at the size the picture is shown (times the
// screen's pixel ratio), not at the picture's own size, so a covered
// screenshot has fewer pixels than the original. That is enough to read, and
// the media pipeline resizes it at send anyway. The boxes are drawn in the
// same View that is captured (CheckScreenshot's screenshot-area, with its
// border outside), so the covers land where the member drew them.
import { err, ok, type Result } from '@kv/kernel';
import type { ComponentRef } from 'react';
import type { View } from 'react-native';
import { captureRef } from 'react-native-view-shot';

import type { Box } from '../screenshots';

export type CoverTarget = {
  /** The View that holds the picture and its covers, at the picture's shape. */
  view: ComponentRef<typeof View> | null;
  uri: string;
  size: { width: number; height: number };
  boxes: Box[];
};

/** The covered picture's new file, or `unreadable_image`. */
export async function coverPicture({ view }: CoverTarget): Promise<Result<string>> {
  if (!view) return err('unreadable_image');
  try {
    return ok(await captureRef(view, { format: 'jpg', quality: 0.92, result: 'tmpfile' }));
  } catch {
    return err('unreadable_image');
  }
}
