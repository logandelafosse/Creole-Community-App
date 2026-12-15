import { t, term, type Shown } from '@kv/localization';
import { Avatar, Button, EmptyState, ListRow } from '@kv/ui/native';
import { View } from 'react-native';

import type { ListedActor } from '../index';

export type FollowListProps = {
  items: ListedActor[];
  /** Shown when the list has nobody in it. */
  emptyTitle: Shown;
  onOpen: (actorId: string) => void;
  /** Loads the next page; leave out when there is none. */
  onMore?: () => void;
  loadingMore?: boolean;
  /** Shows the photo for a media id; the app supplies it (graph may not use media). */
  avatarUri?: (mediaId: string) => string | null;
};

/** A followers or following list, newest first, each row opening that profile. */
export function FollowList({
  items,
  emptyTitle,
  onOpen,
  onMore,
  loadingMore = false,
  avatarUri,
}: FollowListProps) {
  if (items.length === 0) return <EmptyState title={emptyTitle} />;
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
            onPress={() => onOpen(actor.id)}
          />
        );
      })}
      {onMore ? (
        <Button
          testID="follow-list-more"
          variant="secondary"
          label={term('graph.showMore')}
          disabled={loadingMore}
          onPress={onMore}
        />
      ) : null}
    </View>
  );
}
