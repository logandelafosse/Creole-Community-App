// The heart on timeline items, shown before the server confirms it. Each tap
// is kept with the item it was made on: once the timeline holds a newer copy
// of that post (a refresh or a new tab), the server's counts show instead.
// A tap while one is sending is sent after it, so the last tap wins; but when
// a send fails, the taps waiting behind it are dropped with it and the heart
// goes back to what the server has (the error says the tap didn't go through).
import { react, withLikeToggled, type ReactionCounts } from '@kv/content';
import type { FeedItem } from '@kv/feed';
import type { Client } from '@kv/kernel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Reacted = { reactions: ReactionCounts; myReaction: string | null };
type Tap = {
  /** The timeline's item when the tap was made; the tap shows only on it. */
  base: FeedItem;
  value: Reacted;
  /** What the server last took for it, to go back to if a later send fails. */
  confirmed: Reacted | null;
};

const reacted = ({ reactions, myReaction }: Reacted): Reacted => ({ reactions, myReaction });

export function useReactions(
  client: Client,
  items: FeedItem[],
  onError: (code: string) => void,
): { items: FeedItem[]; toggle: (id: string) => void } {
  const [taps, setTaps] = useState<Record<string, Tap>>({});
  // The latest taps and items for the send loop, which outlives a render.
  // Only change() writes the taps, so a newer map is never overwritten.
  const latest = useRef({ taps, items, onError });
  useEffect(() => {
    latest.current.items = items;
    latest.current.onError = onError;
  });
  const sending = useRef(new Set<string>());

  const change = useCallback((id: string, next: (tap: Tap | undefined) => Tap | undefined) => {
    const all = { ...latest.current.taps };
    const tap = next(all[id]);
    if (tap) all[id] = tap;
    else delete all[id];
    latest.current.taps = all;
    setTaps(all);
  }, []);

  // Taps made on an item the timeline no longer holds never show again.
  const prune = useCallback(
    (ids: string[]) => {
      const live = new Set(latest.current.items);
      for (const id of ids) {
        const tap = latest.current.taps[id];
        if (tap && !live.has(tap.base) && !sending.current.has(id)) change(id, () => undefined);
      }
    },
    [change],
  );
  useEffect(() => {
    prune(Object.keys(latest.current.taps));
  }, [items, prune]);

  const send = useCallback(
    async (id: string) => {
      if (sending.current.has(id)) return;
      sending.current.add(id);
      try {
        for (;;) {
          const tap = latest.current.taps[id];
          if (!tap) return;
          const { base, value: sent } = tap;
          const res = await react(client, { type: 'post', id }, sent.myReaction);
          if (!res.ok) {
            // Back to what the server has: the last confirmed tap, or the item itself.
            change(id, (t) => (t?.confirmed ? { ...t, value: t.confirmed } : undefined));
            latest.current.onError(res.code);
            return;
          }
          // Only a tap on the same item takes it as confirmed; one made on a
          // newer copy goes back to that copy if its own send fails.
          change(id, (t) => (t && t.base === base ? { ...t, confirmed: sent } : t));
          if (latest.current.taps[id]?.value.myReaction === sent.myReaction) return;
        }
      } finally {
        sending.current.delete(id);
        prune([id]);
      }
    },
    [client, change, prune],
  );

  const toggle = useCallback(
    (id: string) => {
      const base = latest.current.items.find((i) => i.id === id);
      if (!base) return;
      change(id, (tap) => {
        const shown = tap && tap.base === base ? tap.value : reacted(base);
        const confirmed = tap && tap.base === base ? tap.confirmed : null;
        return { base, value: reacted(withLikeToggled(shown)), confirmed };
      });
      void send(id);
    },
    [change, send],
  );

  const shown = useMemo(
    () =>
      items.map((item) => {
        const tap = taps[item.id];
        return tap && tap.base === item ? { ...item, ...tap.value } : item;
      }),
    [items, taps],
  );

  return { items: shown, toggle };
}
