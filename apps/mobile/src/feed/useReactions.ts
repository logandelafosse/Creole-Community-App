// The heart on posts and comments, shown before the server confirms it. Each
// tap is kept with the reaction counts it was made on: once the list holds a
// newer read of that item (a refresh or a new tab), the server's counts show
// instead. A copy made here with the same counts (a post whose comment count
// changed) keeps the tap. A tap while one is sending is sent after it, so the
// last tap wins; but when a send fails, the taps waiting behind it are dropped
// with it and the heart goes back to what the server has (the error says the
// tap didn't go through). A like the server took is told to the other lists that
// show the item, which keep it as a confirmed tap of their own.
import { react, withLikeToggled, type ReactionCounts } from '@kv/content';
import type { Client } from '@kv/kernel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { announceLike, moment, useLikes } from '@/changes';

/** Anything with a heart: a post or a comment. */
export type Likeable = { id: string; reactions: ReactionCounts; myReaction: string | null };

type Reacted = { reactions: ReactionCounts; myReaction: string | null };
type Tap = {
  /** The item's counts when the tap was made; the tap shows only on them. */
  base: ReactionCounts;
  value: Reacted;
  /** What the server last took for it, to go back to if a later send fails. */
  confirmed: Reacted | null;
};

const reacted = ({ reactions, myReaction }: Reacted): Reacted => ({ reactions, myReaction });

export function useReactions<T extends Likeable>(
  client: Client,
  type: 'post' | 'comment',
  items: T[],
  onError: (code: string) => void,
): { items: T[]; toggle: (id: string) => void } {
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

  // Taps made on counts the list no longer holds never show again.
  const prune = useCallback(
    (ids: string[]) => {
      const live = new Set(latest.current.items.map((i) => i.reactions));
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
          const asked = moment();
          const res = await react(client, { type, id }, sent.myReaction);
          if (!res.ok) {
            // Back to what the server has: the last confirmed tap, or the item itself.
            change(id, (t) => (t?.confirmed ? { ...t, value: t.confirmed } : undefined));
            latest.current.onError(res.code);
            return;
          }
          // Only a tap on the same counts takes it as confirmed; one made on a
          // newer read goes back to that read if its own send fails.
          change(id, (t) => (t && t.base === base ? { ...t, confirmed: sent } : t));
          announceLike({ type, id, kind: sent.myReaction }, sending, asked);
          if (latest.current.taps[id]?.value.myReaction === sent.myReaction) return;
        }
      } finally {
        sending.current.delete(id);
        prune([id]);
      }
    },
    [client, type, change, prune],
  );

  // Liked on another screen. A tap being sent from here is newer and stays shown;
  // if it is refused, the heart goes back to this.
  useLikes(
    useCallback(
      (liked, from) => {
        const { id, kind } = liked;
        if (from === sending || liked.type !== type) return;
        const item = latest.current.items.find((i) => i.id === id);
        if (!item) return;
        const base = item.reactions;
        const waiting = sending.current.has(id);
        change(id, (tap) => {
          const same = tap?.base === base ? tap : undefined;
          if (waiting && !same) return tap;
          const now = (waiting ? same?.confirmed : same?.value) ?? reacted(item);
          const value = now.myReaction === kind ? now : reacted(withLikeToggled(now));
          return { base, value: waiting && same ? same.value : value, confirmed: value };
        });
      },
      [type, change],
    ),
  );

  const toggle = useCallback(
    (id: string) => {
      const item = latest.current.items.find((i) => i.id === id);
      if (!item) return;
      const base = item.reactions;
      change(id, (tap) => {
        const same = tap && tap.base === base;
        const shown = same ? tap.value : reacted(item);
        return {
          base,
          value: reacted(withLikeToggled(shown)),
          confirmed: same ? tap.confirmed : null,
        };
      });
      void send(id);
    },
    [change, send],
  );

  const shown = useMemo(
    () =>
      items.map((item) => {
        const tap = taps[item.id];
        return tap && tap.base === item.reactions ? { ...item, ...tap.value } : item;
      }),
    [items, taps],
  );

  return { items: shown, toggle };
}
