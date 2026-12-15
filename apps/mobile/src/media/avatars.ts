// Photo links for lists of people. Each media id is looked up once per app
// run; rows show initials until their link arrives.
import type { Client } from '@kv/kernel';
import { getMedia, mediaUrl } from '@kv/media';
import { useEffect, useState } from 'react';

const known = new Map<string, string | null>();

/** For tests: forget every link looked up so far. */
export function clearAvatarCache(): void {
  known.clear();
}

/** A function from media id to its thumbnail link, filled in as lookups finish. */
export function useAvatarUrls(
  client: Client | null,
  ids: readonly (string | null)[],
): (mediaId: string) => string | null {
  const [, setVersion] = useState(0);
  const missing = [...new Set(ids.filter((id): id is string => !!id && !known.has(id)))];
  const key = missing.join(',');

  useEffect(() => {
    if (!client || key === '') return;
    let live = true;
    void Promise.all(
      key.split(',').map(async (id) => {
        const res = await getMedia(client, id);
        known.set(id, res.ok ? mediaUrl(client, res.value, 'thumb') : null);
      }),
    ).then(() => {
      if (live) setVersion((v) => v + 1);
    });
    return () => {
      live = false;
    };
  }, [client, key]);

  return (mediaId) => known.get(mediaId) ?? null;
}
