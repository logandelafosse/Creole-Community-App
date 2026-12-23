// Screenshots on a waiting item (US-FB-04, PRD 3.4): edited files on this
// device until the member presses "Send to the team". Only then is each one
// uploaded, through @kv/media, which removes its metadata first.
import type { Result } from '@kv/kernel';

import type { Screenshot, WaitingItem } from './item';

/** Uploads one screenshot file: its new media id, or a media error code. */
export type ScreenshotUpload = (uri: string) => Promise<Result<string>>;

/** What preparePhoto answers when the file can't be read: it has gone (US-FB-04, 3.9). */
const GONE = 'unreadable_image';

export type Uploaded = {
  /** The item with every media id so far, and without the screenshots that have gone. */
  item: WaitingItem;
  /** How many screenshots were dropped because their file has gone. */
  gone: number;
  /** An upload failed for another reason: nothing may be sent. */
  failed: boolean;
};

/**
 * Uploads, one at a time, each screenshot that has no media id yet. Stops at
 * the first failure, or when `go()` says the screen's owner changed. The item
 * keeps the ids it got, so the next press uploads only what is left. Only a
 * screenshot that was never sent is uploaded or dropped, and an item with one
 * was never admitted with it, so the idempotency key can stay.
 */
export async function uploadScreenshots(
  item: WaitingItem,
  upload: ScreenshotUpload,
  go: () => boolean = () => true,
): Promise<Uploaded> {
  const kept: Screenshot[] = [];
  let gone = 0;
  let failed = false;
  for (const shot of item.screenshots) {
    if (shot.mediaId || failed) {
      kept.push(shot);
      continue;
    }
    if (!shot.uri) {
      gone += 1;
      continue;
    }
    if (!go()) {
      failed = true;
      kept.push(shot);
      continue;
    }
    const sent = await upload(shot.uri);
    if (sent.ok) kept.push({ uri: shot.uri, mediaId: sent.value });
    else if (sent.code === GONE) gone += 1;
    else {
      failed = true;
      kept.push(shot);
    }
  }
  return { item: { ...item, screenshots: kept }, gone, failed };
}

/**
 * The item with its uploads forgotten, after the server said it no longer has
 * them (SendOutcome.reupload): each screenshot keeps its file, so the next
 * press uploads it again; one with no file left (a web page reloaded) is
 * dropped, and counted for the notice.
 */
export function forgetUploads(item: WaitingItem): { item: WaitingItem; gone: number } {
  const kept = item.screenshots.flatMap((s): Screenshot[] => (s.uri ? [{ uri: s.uri }] : []));
  return {
    item: { ...item, screenshots: kept },
    gone: item.screenshots.length - kept.length,
  };
}

/** Width and height that fit inside the area, keeping the shape. */
export function fitInto(
  size: { width: number; height: number },
  area: { width: number; height: number },
) {
  if (size.width <= 0 || size.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(area.width / size.width, area.height / size.height);
  return {
    width: Math.max(1, Math.floor(size.width * scale)),
    height: Math.max(1, Math.floor(size.height * scale)),
  };
}

/** A part of a picture, as fractions (0 to 1) of its width and height. */
export type Box = { x: number; y: number; width: number; height: number };

const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);

/**
 * The box a drag from `from` to `to` draws over a picture shown at `shown`
 * (points), kept inside it; null when it is too small to mean anything (a tap).
 */
export function dragBox(
  from: { x: number; y: number },
  to: { x: number; y: number },
  shown: { width: number; height: number },
  min = 12,
): Box | null {
  const [ax, bx] = [clamp(from.x, shown.width), clamp(to.x, shown.width)];
  const [ay, by] = [clamp(from.y, shown.height), clamp(to.y, shown.height)];
  const [x1, x2, y1, y2] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)];
  if (x2 - x1 < min || y2 - y1 < min || shown.width <= 0 || shown.height <= 0) return null;
  return {
    x: x1 / shown.width,
    y: y1 / shown.height,
    width: (x2 - x1) / shown.width,
    height: (y2 - y1) / shown.height,
  };
}

/** A box in the picture's own pixels, whole and inside it, as the crop tool takes it. */
export function inPixels(box: Box, size: { width: number; height: number }) {
  const originX = clamp(Math.floor(box.x * size.width), size.width - 1);
  const originY = clamp(Math.floor(box.y * size.height), size.height - 1);
  return {
    originX,
    originY,
    width: Math.max(1, Math.min(size.width - originX, Math.ceil(box.width * size.width))),
    height: Math.max(1, Math.min(size.height - originY, Math.ceil(box.height * size.height))),
  };
}
