// Post photo links. Each photo is signed from its own bucket and kept until
// shortly before it expires, then signed again. Rows asking in the same commit
// (one microtask) share one request. A photo that failed waits before rows ask
// again: a short while after a failed request, longer after a refusal.
import { useRequestGate, type Client } from '@kv/kernel';
import { POST_PHOTO_LINK_SECONDS, signedPhotoUrls, type MediaRef, type MediaSize } from '@kv/media';
import { useEffect, useState } from 'react';

import { mediaWait, onRetryFailedMedia, useMediaRefs, type PhotoWait } from './avatars';

/** A link is signed again this long before it expires. */
const RESIGN_BEFORE_MS = 2 * 60_000;
/** How long a photo waits before it is asked for again after a whole request failed. */
const RETRY_AFTER_MS = 30_000;
/** After the server refused just that photo (a post this viewer can never see), asking often only adds load. */
const REFUSED_RETRY_AFTER_MS = 10 * 60_000;

type Photo = Pick<MediaRef, 'bucket' | 'path' | 'purpose'>;
type Wanted = { photo: Photo; size: MediaSize; done: () => void };

const signed = new Map<string, { url: string; expiresAt: number }>();
const failedUntil = new Map<string, number>();
const signing = new Map<string, Promise<void>>();
// Failed photos the server did answer about: it signs no link for them.
const refused = new Set<string>();
const waiting = new Map<Client, Map<string, Wanted>>();
// Bumped on a clear, so a request that ends after it keeps nothing.
let generation = 0;

// Registered at load, so it runs before any row's wake and also covers rows mounted later.
onRetryFailedMedia(() => failedUntil.clear());

/** Forget every signed link: on sign-out and account switch, and between tests. */
export function clearPostPhotoCache(): void {
  generation += 1;
  // Rows waiting on a request that will not run now are woken to ask again.
  for (const batch of waiting.values()) for (const want of batch.values()) want.done();
  signed.clear();
  failedUntil.clear();
  refused.clear();
  signing.clear();
  waiting.clear();
}

const keyOf = (photo: Photo, size: MediaSize) => `${photo.bucket}/${photo.path}/${size}`;

async function flush(client: Client): Promise<void> {
  const batch = waiting.get(client);
  waiting.delete(client);
  if (!batch) return;
  const gen = generation;
  const sizes = new Set([...batch.values()].map((w) => w.size));
  for (const size of sizes) {
    const group = [...batch].filter(([, w]) => w.size === size);
    let urls: (string | null)[] = [];
    let requestOk = false;
    try {
      const res = await signedPhotoUrls(
        client,
        group.map(([, w]) => w.photo),
        size,
      );
      requestOk = res.ok;
      if (res.ok) urls = res.value;
    } finally {
      for (const [i, [key, want]] of group.entries()) {
        const url = urls[i];
        if (gen === generation) {
          if (url) {
            signed.set(key, { url, expiresAt: Date.now() + POST_PHOTO_LINK_SECONDS * 1000 });
            failedUntil.delete(key);
          } else {
            failedUntil.set(
              key,
              Date.now() + (requestOk ? REFUSED_RETRY_AFTER_MS : RETRY_AFTER_MS),
            );
          }
          if (requestOk && !url) refused.add(key);
          else refused.delete(key);
          signing.delete(key);
        }
        want.done();
      }
    }
  }
}

function sign(client: Client, photo: Photo, size: MediaSize): Promise<void> {
  const key = keyOf(photo, size);
  const running = signing.get(key);
  if (running) return running;
  let batch = waiting.get(client);
  if (!batch) {
    batch = new Map();
    waiting.set(client, batch);
    void Promise.resolve().then(() => flush(client));
  }
  const queued = batch;
  const done = new Promise<void>((resolve) => queued.set(key, { photo, size, done: resolve }));
  signing.set(key, done);
  return done;
}

/** Why `usePostPhotoUrls` has no link for a photo; `ref` is its details, null while unknown. */
export function postPhotoWait(mediaId: string, ref: MediaRef | null, size: MediaSize): PhotoWait {
  if (!ref) return mediaWait(mediaId);
  const key = keyOf(ref, size);
  if (refused.has(key)) return 'gone';
  return failedUntil.has(key) ? 'failed' : 'loading';
}

/** A function from media id to a short-lived link to its photo at `size`. */
export function usePostPhotoUrls(
  client: Client | null,
  ids: readonly (string | null)[],
  size: MediaSize,
): (mediaId: string) => string | null {
  const refOf = useMediaRefs(client, ids);
  const gate = useRequestGate(client);
  // Bumped when signing ends, a link is due to be signed again or a refresh asks for failed photos.
  const [tick, setTick] = useState(0);
  const photos = [...new Set(ids)].flatMap((id) => {
    const ref = id ? refOf(id) : null;
    return ref ? [{ bucket: ref.bucket, path: ref.path, purpose: ref.purpose }] : [];
  });
  const key = JSON.stringify(photos);

  useEffect(() => {
    if (!client || key === '[]') return;
    const wake = () => setTick((n) => n + 1);
    const now = Date.now();
    const asked: Photo[] = [];
    const dues: number[] = [];
    for (const photo of JSON.parse(key) as Photo[]) {
      const k = keyOf(photo, size);
      const link = signed.get(k);
      // A link in its re-sign window still works, so it stays shown until it expires;
      // a failed re-sign waits out the retry pause like any other failure.
      if (link && link.expiresAt <= now) signed.delete(k);
      const due = Math.max(link ? link.expiresAt - RESIGN_BEFORE_MS : now, failedUntil.get(k) ?? 0);
      if (due > now) dues.push(due);
      else asked.push(photo);
    }
    const timer = dues.length > 0 ? setTimeout(wake, Math.min(...dues) - now) : null;
    const unsubscribe = onRetryFailedMedia(wake);
    if (asked.length > 0) {
      void gate.latest('sign', () => Promise.all(asked.map((p) => sign(client, p, size))), wake);
    }
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [client, key, size, tick, gate]);

  return (mediaId) => {
    const ref = refOf(mediaId);
    const link = ref ? signed.get(keyOf(ref, size)) : null;
    return link && link.expiresAt > Date.now() ? link.url : null;
  };
}
