import { t, term } from '@kv/localization';
import { Avatar, Button, EmptyState, ListRow } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import type { ListedActor } from '../index';

export type BlockedListProps = {
  items: ListedActor[];
  /**
   * Unblocks one actor. The row leaves the list at once; if this returns a
   * promise that resolves to false, the row comes back.
   */
  onUnblock: (actorId: string) => void | Promise<boolean>;
  /** The actor being unblocked, whose button waits. */
  busyId?: string | null;
  /** Shows the photo for a media id; the app supplies it (graph may not use media). */
  avatarUri?: (mediaId: string) => string | null;
};

/** The people and pages the caller blocks, each with Unblock. */
export function BlockedList({ items, onUnblock, busyId = null, avatarUri }: BlockedListProps) {
  // Rows unblocked here, hidden at once without waiting for the parent.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const shown = items.filter((actor) => !removed.has(actor.id));

  const unblock = (actorId: string) => {
    setRemoved((prev) => new Set(prev).add(actorId));
    const res = onUnblock(actorId);
    if (res) {
      void res.then((done) => {
        if (done) return;
        setRemoved((prev) => {
          const next = new Set(prev);
          next.delete(actorId);
          return next;
        });
      });
    }
  };

  if (shown.length === 0) {
    return (
      <EmptyState title={term('graph.blockedEmptyTitle')} body={term('graph.blockedEmptyBody')} />
    );
  }
  return (
    <View className="gap-2">
      {shown.map((actor) => {
        const name = actor.name ?? t('graph.noName');
        return (
          <ListRow
            key={actor.id}
            variant="card"
            title={name}
            leading={
              <Avatar
                name={name}
                uri={(actor.avatarMediaId && avatarUri?.(actor.avatarMediaId)) || undefined}
                size="sm"
              />
            }
            trailing={
              <Button
                testID={`unblock-${actor.id}`}
                variant="secondary"
                label={term('graph.unblock')}
                accessibilityLabel={t('graph.unblockNamed', { name })}
                disabled={busyId === actor.id}
                onPress={() => unblock(actor.id)}
              />
            }
          />
        );
      })}
    </View>
  );
}
