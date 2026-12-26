import { t, type Shown } from '@kv/localization';
import { Avatar, Button, EmptyState, ListRow } from '@kv/ui/native';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';

import type { ListedActor } from '../index';

export type UndoListProps = {
  items: ListedActor[];
  /** The button on each row, and its accessible name for one person or page. */
  undoLabel: Shown;
  undoNamed: (name: string) => string;
  /** The button's testID is this, a dash and the actor's id. */
  testIDPrefix: string;
  emptyTitle: Shown;
  emptyBody: Shown;
  /**
   * Takes one actor off the list. The row leaves at once; if this returns a
   * promise that resolves to false or rejects, the row comes back. With no
   * promise, the parent shows a failure by keeping the actor in `items`.
   */
  onUndo: (actorId: string) => void | Promise<boolean>;
  /** The actor being taken off, whose button waits. */
  busyId?: string | null;
  /** Shows the photo for a media id; the app supplies it (graph may not use media). */
  avatarUri?: (mediaId: string) => string | null;
  /** Shown under the rows, such as Show more. While it is there the list isn't empty. */
  footer?: ReactNode;
};

/** People and pages the caller put on a list (blocked, muted), each with a button to undo it. */
export function UndoList({
  items,
  undoLabel,
  undoNamed,
  testIDPrefix,
  emptyTitle,
  emptyBody,
  onUndo,
  busyId = null,
  avatarUri,
  footer = null,
}: UndoListProps) {
  // Rows undone here, hidden at once without waiting for the parent.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  // Forget a hidden row once the parent drops it, so it shows again if the
  // same actor is put on the list again later.
  const ids = items.map((actor) => actor.id).join(',');
  const [seenIds, setSeenIds] = useState(ids);
  if (ids !== seenIds) {
    setSeenIds(ids);
    setRemoved((prev) => new Set([...prev].filter((id) => items.some((a) => a.id === id))));
  }
  const shown = items.filter((actor) => !removed.has(actor.id));

  const restore = (actorId: string) =>
    setRemoved((prev) => {
      const next = new Set(prev);
      next.delete(actorId);
      return next;
    });

  const undo = (actorId: string) => {
    setRemoved((prev) => new Set(prev).add(actorId));
    const res = onUndo(actorId);
    if (res) {
      res.then(
        (done) => {
          if (!done) restore(actorId);
        },
        () => restore(actorId),
      );
    }
  };

  if (shown.length === 0 && !footer) return <EmptyState title={emptyTitle} body={emptyBody} />;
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
                testID={`${testIDPrefix}-${actor.id}`}
                variant="secondary"
                label={undoLabel}
                accessibilityLabel={undoNamed(name)}
                disabled={busyId === actor.id}
                onPress={() => undo(actor.id)}
              />
            }
          />
        );
      })}
      {footer}
    </View>
  );
}
