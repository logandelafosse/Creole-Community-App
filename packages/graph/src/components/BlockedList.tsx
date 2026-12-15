import { t, term } from '@kv/localization';
import { Avatar, Button, EmptyState, ListRow } from '@kv/ui/native';
import { View } from 'react-native';

import type { ListedActor } from '../index';

export type BlockedListProps = {
  items: ListedActor[];
  onUnblock: (actorId: string) => void;
  /** The actor being unblocked, whose button waits. */
  busyId?: string | null;
  /** Shows the photo for a media id; the app supplies it (graph may not use media). */
  avatarUri?: (mediaId: string) => string | null;
};

/** The people and pages the caller blocks, each with Unblock. */
export function BlockedList({ items, onUnblock, busyId = null, avatarUri }: BlockedListProps) {
  if (items.length === 0) {
    return (
      <EmptyState title={term('graph.blockedEmptyTitle')} body={term('graph.blockedEmptyBody')} />
    );
  }
  return (
    <View className="gap-2">
      {items.map((actor) => {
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
                onPress={() => onUnblock(actor.id)}
              />
            }
          />
        );
      })}
    </View>
  );
}
