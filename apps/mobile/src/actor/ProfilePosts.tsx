// A profile's posts (K54), or a group's (K55): the actor or group timeline,
// newest first, with Show more at the end. The heart works as on Home; a post
// deleted here, or by someone I just blocked or muted, drops out at once, and one
// edited shows its new text. The page scrolls as one, so the list is not
// virtualized.
import { FeedItem } from '@kv/content/native';
import { useTimeline, type FeedItem as Item } from '@kv/feed';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useHiddenPeople } from '@/changes';
import { useReactions } from '@/feed/useReactions';
import { useMediaUrls, usePhotoShapes } from '@/media/avatars';
import { usePostPhotoUrls } from '@/media/postPhotos';
import { usePostEdits } from '@/post/edited';
import { useRemovedPosts } from '@/post/removed';
import { useShownPost } from '@/post/shownPost';

type Props = {
  client: Client;
  kind?: 'actor' | 'group';
  /** The actor or group. */
  id: string;
  onOpenPost: (id: string) => void;
  onOpenAuthor?: (actorId: string) => void;
};

function Row({
  client,
  item,
  onOpen,
  onOpenAuthor,
  onToggle,
}: {
  client: Client;
  item: Item;
  onOpen: () => void;
  onOpenAuthor?: () => void;
  onToggle: () => void;
}) {
  const avatarId = item.author.hidden ? null : item.author.avatarMediaId;
  const avatar = useMediaUrls(client, [avatarId], 'thumb');
  const photo = usePostPhotoUrls(client, item.photoMediaIds, 'feed');
  const photoShape = usePhotoShapes(client, item.photoMediaIds);
  const shown = useShownPost(item);
  return (
    <FeedItem
      post={shown}
      author={item.author}
      avatarUri={avatarId ? avatar(avatarId) : null}
      photoUri={photo}
      photoShape={photoShape}
      onOpen={onOpen}
      onOpenAuthor={onOpenAuthor}
      onToggleLike={onToggle}
    />
  );
}

export function ProfilePosts({ client, kind = 'actor', id, onOpenPost, onOpenAuthor }: Props) {
  const tl = useTimeline(client, kind, id);
  const [reactError, setReactError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const reactions = useReactions(client, 'post', tl.items, setReactError);
  usePostEdits(tl.update);
  const removed = useRemovedPosts();
  const hidden = useHiddenPeople().all;
  const items = reactions.items.filter((i) => !removed.has(i.id) && !hidden.has(i.authorActorId));
  const title = term('screens.actor.postsTitle');

  return (
    <View className="gap-3">
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
      {reactError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(reactError)}
        </Text>
      ) : null}
      {tl.loading ? <ActivityIndicator accessibilityLabel={t('app.loading')} /> : null}
      {!tl.loading && items.length === 0 && !tl.error && !tl.hasMore ? (
        <Text tone="muted">
          <ShownText value={term('screens.actor.postsEmpty')} />
        </Text>
      ) : null}
      {/* Cards sit 12 from the screen's edge, as on Home. */}
      <View className="-mx-3 gap-3">
        {items.map((item) => (
          <Row
            key={item.id}
            client={client}
            item={item}
            onOpen={() => onOpenPost(item.id)}
            onOpenAuthor={onOpenAuthor ? () => onOpenAuthor(item.authorActorId) : undefined}
            onToggle={() => {
              setReactError(null);
              reactions.toggle(item.id);
            }}
          />
        ))}
      </View>
      {tl.error ? (
        <View testID="profile-posts-error" className="items-center gap-2">
          <Text tone="destructive" accessibilityRole="alert" className="text-center">
            {errorText(tl.error)}
          </Text>
          <Button
            variant="secondary"
            label={term('app.error.retry')}
            onPress={() => void (tl.failed === 'more' ? tl.loadMore() : tl.refresh())}
          />
        </View>
      ) : tl.hasMore ? (
        <Button
          testID="profile-posts-more"
          variant="secondary"
          label={term('screens.actor.morePosts')}
          disabled={loadingMore}
          onPress={() => {
            setLoadingMore(true);
            void tl.loadMore().finally(() => setLoadingMore(false));
          }}
        />
      ) : null}
    </View>
  );
}
