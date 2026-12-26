// The composer's photos (K53): picked from the device, up to the number a
// post holds, and uploaded through media only when the post is sent.
import { MAX_POST_PHOTOS } from '@kv/content';
import type { Client, Result } from '@kv/kernel';
import { pickPhoto, uploadFromDevice } from '@kv/media/native';
import { useCallback, useRef, useState } from 'react';

import type { DraftPhoto } from './draft';

export type Photo = DraftPhoto & {
  key: number;
  /** The media id once uploaded for this post. */
  id: string | null;
  status: 'waiting' | 'uploading' | 'done' | 'failed';
  /** Why the upload failed, as an error code. */
  error: string | null;
};

const make = (key: number, p: DraftPhoto): Photo => ({
  key,
  uri: p.uri,
  id: p.id ?? null,
  status: p.id ? 'done' : 'waiting',
  error: null,
});

export function usePhotos() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const nextKey = useRef(0);
  /** Photos from a saved draft (uploaded when sent, unless it kept their media ids), or none. */
  const restore = useCallback(
    (list: DraftPhoto[]) => setPhotos(list.map((p) => make(nextKey.current++, p))),
    [],
  );
  const update = (key: number, patch: Partial<Photo>) =>
    setPhotos((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  return {
    photos,
    restore,
    /** Opens the picker; a picked photo is added, a closed picker adds nothing. */
    add: async (): Promise<Result<null>> => {
      const picked = await pickPhoto('post');
      if (!picked.ok) return picked;
      const uri = picked.value;
      if (uri) {
        setPhotos((list) =>
          list.length >= MAX_POST_PHOTOS ? list : [...list, make(nextKey.current++, { uri })],
        );
      }
      return { ok: true, value: null };
    },
    remove: (key: number) => setPhotos((list) => list.filter((p) => p.key !== key)),
    /** Forgets the media ids, so the next send uploads every photo again. */
    forgetUploads: () =>
      setPhotos((list) => list.map((p) => ({ ...p, id: null, status: 'waiting', error: null }))),
    /** Uploads every photo not yet uploaded: their ids in order, or null if any failed. */
    uploadAll: async (client: Client): Promise<string[] | null> => {
      const ids = await Promise.all(
        photos.map(async (p) => {
          if (p.id) return p.id;
          update(p.key, { status: 'uploading', error: null });
          const res = await uploadFromDevice(client, p.uri, 'post');
          update(
            p.key,
            res.ok
              ? { status: 'done', id: res.value, error: null }
              : { status: 'failed', error: res.code },
          );
          return res.ok ? res.value : null;
        }),
      );
      return ids.every((id): id is string => id !== null) ? ids : null;
    },
  };
}
