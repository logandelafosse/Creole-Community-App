// Photo links by media id. Rows that ask at the same time share one read of
// their ids; an id being read is never asked for twice. A found photo is kept
// until sign-out; a failed one waits a short while, then rows still showing it
// ask again (or at once after retryFailedMedia). Rows show initials or a sand
// frame until their link arrives.
import type { Client } from '@kv/kernel';
import { getMediaMany, mediaUrl, type MediaRef, type MediaSize } from '@kv/media';
import { useEffect, useState } from 'react';

/** How long a failed id waits before it is asked for again. */
const RETRY_AFTER_MS = 30_000;
/** Ids per read, to keep the request short. */
const PER_READ = 50;

const known = new Map<string, MediaRef>();
const failedUntil = new Map<string, number>();
const reading = new Map<string, Promise<void>>();
// Failed ids the server did answer about: it has no such photo for this account.
const absent = new Set<string>();
// Ids asked for in this turn of the event loop, per client, read together.
const waiting = new Map<Client, Map<string, () => void>>();
// Rows on screen, woken when failed ids may be asked for again.
const wakers = new Set<() => void>();
// Bumped on a clear, so a read that ends after it keeps nothing.
let generation = 0;

/** Forget every photo looked up so far: on sign-out, and between tests. */
export function clearAvatarCache(): void {
  generation += 1;
  // Rows waiting on a read that will not run now are woken to ask again.
  for (const batch of waiting.values()) for (const done of batch.values()) done();
  known.clear();
  failedUntil.clear();
  absent.clear();
  reading.clear();
  waiting.clear();
}

/** Ask again now for failed ids, on screen and later (a pull to refresh). */
export function retryFailedMedia(): void {
  failedUntil.clear();
  for (const wake of wakers) wake();
}

/** Run `retry` on every retryFailedMedia, so other photo kinds retry too. Returns the unsubscribe. */
export function onRetryFailedMedia(retry: () => void): () => void {
  wakers.add(retry);
  return () => void wakers.delete(retry);
}

// Whether an id may be asked for now; an ended pause is forgotten.
function ready(id: string, now: number): boolean {
  const until = failedUntil.get(id);
  if (until === undefined) return true;
  if (until > now) return false;
  failedUntil.delete(id);
  return true;
}

async function readBatch(client: Client): Promise<void> {
  const batch = waiting.get(client);
  waiting.delete(client);
  if (!batch) return;
  const gen = generation;
  const ids = [...batch.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += PER_READ) chunks.push(ids.slice(i, i + PER_READ));
  await Promise.all(
    chunks.map(async (chunk) => {
      const res = await getMediaMany(client, chunk);
      const found = new Map(res.ok ? res.value.map((ref) => [ref.id, ref]) : []);
      const retryAt = Date.now() + RETRY_AFTER_MS;
      for (const id of chunk) {
        if (gen === generation) {
          const ref = found.get(id);
          if (ref) known.set(id, ref);
          else failedUntil.set(id, retryAt);
          if (res.ok && !ref) absent.add(id);
          else absent.delete(id);
          reading.delete(id);
        }
        batch.get(id)?.();
      }
    }),
  );
}

// The read for an id: the one already running, or a place in this turn's batch.
function lookup(client: Client, id: string): Promise<void> {
  const running = reading.get(id);
  if (running) return running;
  let batch = waiting.get(client);
  if (!batch) {
    batch = new Map();
    waiting.set(client, batch);
    void Promise.resolve().then(() => readBatch(client));
  }
  const ids = batch;
  const done = new Promise<void>((resolve) => ids.set(id, resolve));
  reading.set(id, done);
  return done;
}

/** A function from media id to its details, filled in as lookups finish. */
export function useMediaRefs(
  client: Client | null,
  ids: readonly (string | null)[],
): (mediaId: string) => MediaRef | null {
  // Bumped when reads end, a pause ends or a retry is asked for: the row
  // renders again and asks for what is still missing.
  const [tick, setTick] = useState(0);
  // Ids this row has no photo for yet.
  const key = [...new Set(ids)].filter((id): id is string => !!id && !known.has(id)).join(',');

  useEffect(() => {
    if (!client || key === '') return;
    let live = true;
    const wake = () => {
      if (live) setTick((n) => n + 1);
    };
    wakers.add(wake);
    const now = Date.now();
    const all = key.split(',');
    const asked = all.filter((id) => ready(id, now));
    // A failed id waits out its pause with no photo; then the row asks again.
    const pauses = all.flatMap((id) => failedUntil.get(id) ?? []);
    const timer =
      pauses.length > 0 ? setTimeout(wake, Math.max(0, Math.min(...pauses) - now)) : null;
    if (asked.length > 0) void Promise.all(asked.map((id) => lookup(client, id))).then(wake);
    return () => {
      live = false;
      wakers.delete(wake);
      if (timer) clearTimeout(timer);
    };
  }, [client, key, tick]);

  return (mediaId) => known.get(mediaId) ?? null;
}

/** Why a photo has no link: it is still asked for, the request failed, or it isn't there. */
export type PhotoWait = 'loading' | 'failed' | 'gone';

/** Why `useMediaRefs` has no details for an id. */
export function mediaWait(mediaId: string): PhotoWait {
  if (absent.has(mediaId)) return 'gone';
  return failedUntil.has(mediaId) ? 'failed' : 'loading';
}

/** A function from media id to its public link at `size`, filled in as lookups finish. */
export function useMediaUrls(
  client: Client | null,
  ids: readonly (string | null)[],
  size: MediaSize,
): (mediaId: string) => string | null {
  const refOf = useMediaRefs(client, ids);
  return (mediaId) => {
    const ref = refOf(mediaId);
    return ref && client ? mediaUrl(client, ref, size) : null;
  };
}

/** A function from media id to the photo's width over its height, or null until it is known. */
export function usePhotoShapes(
  client: Client | null,
  ids: readonly (string | null)[],
): (mediaId: string) => number | null {
  const refOf = useMediaRefs(client, ids);
  return (mediaId) => {
    const ref = refOf(mediaId);
    return ref && ref.width > 0 && ref.height > 0 ? ref.width / ref.height : null;
  };
}

/** Thumbnail links for lists of people. */
export function useAvatarUrls(
  client: Client | null,
  ids: readonly (string | null)[],
): (mediaId: string) => string | null {
  return useMediaUrls(client, ids, 'thumb');
}
