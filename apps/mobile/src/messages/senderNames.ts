// Names of a group chat's senders (K68), looked up once per screen. A sender
// the viewer can't see (a hidden profile, not_found) stays null and reads as
// "Member"; any other failure is tried again a few times.
import { getActor } from '@kv/actors';
import type { Client } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

/** How long to wait before looking up a failed name again. */
export const SENDER_RETRY_MS = 5000;
/** Lookups of one name in all while it fails for a reason other than not_found. */
const TRIES = 3;

export function useSenderNames(client: Client | null, ids: readonly string[]) {
  const [names, setNames] = useState<ReadonlyMap<string, string | null>>(new Map());
  // Being looked up now, so a new sender doesn't fetch the others again.
  const pending = useRef(new Set<string>());
  const fails = useRef(new Map<string, number>());
  // Failed since the last retry: asked again only when the retry comes.
  const resting = useRef(new Set<string>());
  const [retry, setRetry] = useState(0);
  const live = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);
  const wanted = [...new Set(ids)]
    .filter((id) => !names.has(id))
    .sort()
    .join(',');

  useEffect(() => {
    if (!client || !wanted) return;
    const ask = wanted
      .split(',')
      .filter(
        (id) =>
          !pending.current.has(id) &&
          !resting.current.has(id) &&
          (fails.current.get(id) ?? 0) < TRIES,
      );
    if (!ask.length) return;
    ask.forEach((id) => pending.current.add(id));
    void Promise.all(ask.map((id) => getActor(client, id))).then((found) => {
      ask.forEach((id) => pending.current.delete(id));
      if (!live.current) return;
      const got = new Map<string, string | null>();
      ask.forEach((id, i) => {
        const res = found[i];
        if (res?.ok) got.set(id, res.value.name);
        else if (res?.code === 'not_found') got.set(id, null);
        else {
          fails.current.set(id, (fails.current.get(id) ?? 0) + 1);
          resting.current.add(id);
        }
      });
      if (got.size) setNames((known) => new Map([...known, ...got]));
      if (got.size < ask.length && !timer.current) {
        timer.current = setTimeout(() => {
          timer.current = null;
          resting.current.clear();
          setRetry((n) => n + 1);
        }, SENDER_RETRY_MS);
      }
    });
  }, [client, wanted, retry]);

  return useCallback((id: string) => names.get(id) ?? null, [names]);
}
