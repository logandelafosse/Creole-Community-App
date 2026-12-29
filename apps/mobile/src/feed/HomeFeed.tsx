// The Home tab (K52): a greeting, the write bar, Everyone and Following, and
// the timeline. Reads come from useTimeline only; the heart changes at once
// and goes back if the reaction fails (useReactions).
import Ionicons from '@expo/vector-icons/Ionicons';
import { contentStatusKey, heldReasonKey } from '@kv/content';
import { FeedItem } from '@kv/content/native';
import { useTimeline, type FeedItem as Item } from '@kv/feed';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Button, EmptyState, ErrorState, Tabs, Text, useColorScheme } from '@kv/ui/native';
import { FlashList } from '@shopify/flash-list';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';

import { useReactions } from './useReactions';

import { setPostedNotice, usePostedNotice, type PostedNotice } from '@/compose/posted';
import { retryFailedMedia, useMediaUrls, usePhotoShapes } from '@/media/avatars';
import { usePostPhotoUrls } from '@/media/postPhotos';
import { useHiddenPeople } from '@/changes';
import { usePostEdits } from '@/post/edited';
import { useRemovedPosts } from '@/post/removed';
import { useShownPost } from '@/post/shownPost';

type Nav = {
  onCompose: () => void;
  onOpenPost: (id: string) => void;
  onOpenAuthor: (actorId: string) => void;
  /** Following is empty: where to find people, pages and groups to follow. */
  onFindPeople: () => void;
  onEvents: () => void;
};

type Props = Nav & { client: Client | null };
type Kind = 'everyone' | 'following';

const TABS = [
  { value: 'everyone', label: term('screens.home.everyone') },
  { value: 'following', label: term('screens.home.following') },
];

function Header({ onCompose, onEvents }: Pick<Nav, 'onCompose' | 'onEvents'>) {
  const scheme = useColorScheme();
  return (
    <View className="gap-3 px-4 pt-2">
      <View className="flex-row items-center gap-2">
        <Text variant="display" accessibilityRole="header" className="flex-1">
          <ShownText value={term('screens.home.greeting')} />
        </Text>
        <Button
          testID="home-events"
          variant="ghost"
          label={term('screens.home.openEvents')}
          onPress={onEvents}
        />
      </View>
      <Pressable
        testID="home-write"
        accessibilityRole="button"
        accessibilityLabel={shownLabel(term('screens.home.writePost'))}
        onPress={onCompose}
        className="min-h-16 w-full flex-row items-center gap-3 rounded-full bg-card py-2 pl-5 pr-2 active:scale-[0.97] dark:bg-card-dark"
        style={softShadow}
      >
        <Text tone="muted" className="flex-1">
          <ShownText value={term('screens.home.writePrompt')} />
        </Text>
        <View className="h-12 w-12 items-center justify-center rounded-full bg-accent dark:bg-accent-dark">
          <Ionicons name="pencil" size={22} color={color('accent-foreground', scheme)} />
        </View>
      </Pressable>
    </View>
  );
}

const Row = memo(function Row({
  client,
  item,
  onToggle,
  onOpenPost,
  onOpenAuthor,
}: Pick<Nav, 'onOpenPost' | 'onOpenAuthor'> & {
  client: Client;
  item: Item;
  onToggle: (id: string) => void;
}) {
  // A hidden profile's photo is not looked up.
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
      onOpen={() => onOpenPost(item.id)}
      onOpenAuthor={() => onOpenAuthor(item.authorActorId)}
      onToggleLike={() => onToggle(item.id)}
    />
  );
});

// Rows of one shape share recycled views.
function itemType(item: Item): string {
  if (item.photoMediaIds.length > 0) return 'photo';
  if (item.subject) return 'subject';
  if (item.linkUrl) return 'link';
  return 'text';
}

function LoadError({
  testID,
  code,
  onRetry,
}: {
  testID: string;
  code: string;
  onRetry: () => void;
}) {
  return (
    <View testID={testID} className="items-center gap-2 px-6 py-4">
      <Text tone="destructive" accessibilityRole="alert" className="text-center">
        {errorText(code)}
      </Text>
      <Button variant="secondary" label={term('app.error.retry')} onPress={onRetry} />
    </View>
  );
}

function postedWords(created: PostedNotice): string {
  if (created.state === 'unsure') return t('screens.home.postedUnsure');
  const held = heldReasonKey(created);
  const status = contentStatusKey(created);
  return held && status
    ? t('screens.home.postedHeld', { reason: t(held), status: t(status) })
    : t('screens.home.posted');
}

// What became of the post just sent: up, held with why it waits, or not known.
function PostedNote({ created }: { created: PostedNotice }) {
  return (
    <View
      testID="feed-posted-note"
      className="mx-4 gap-3 rounded-card bg-muted p-4 dark:bg-muted-dark"
    >
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite">
        {postedWords(created)}
      </Text>
      <Button
        variant="secondary"
        label={term('screens.home.dismissNote')}
        onPress={() => setPostedNotice(null)}
        className="self-start"
      />
    </View>
  );
}

function Gap() {
  return <View className="h-3" />;
}

function Timeline({ client, ...nav }: Nav & { client: Client }) {
  const [kind, setKind] = useState<Kind>('everyone');
  const tl = useTimeline(client, kind);
  const [reactError, setReactError] = useState<string | null>(null);
  const reactions = useReactions(client, 'post', tl.items, setReactError);
  // A post just sent from the composer: load the timeline again to show it.
  const posted = usePostedNotice();
  const shownPost = useRef(posted?.id ?? null);
  const { refresh: reload } = tl;
  useEffect(() => {
    if (!posted || posted.id === shownPost.current) return;
    shownPost.current = posted.id;
    void reload();
  }, [posted, reload]);
  usePostEdits(tl.update);
  // A post deleted on its own screen, or by someone I just blocked or muted,
  // leaves at once, before the next refresh.
  const removed = useRemovedPosts();
  const hidden = useHiddenPeople().all;
  const items = useMemo(
    () => reactions.items.filter((i) => !removed.has(i.id) && !hidden.has(i.authorActorId)),
    [reactions.items, removed, hidden],
  );
  // All that was loaded left: the next page follows, as it would under a full list.
  // Asked again when the items change, since a call during another load does nothing.
  const { loadMore } = tl;
  const nextInstead = items.length === 0 && tl.hasMore && !tl.failed;
  useEffect(() => {
    if (nextInstead) void loadMore();
  }, [nextInstead, loadMore, tl.items]);
  const { toggle: toggleLike } = reactions;
  const toggle = useCallback(
    (id: string) => {
      setReactError(null);
      toggleLike(id);
    },
    [toggleLike],
  );
  const refresh = () => {
    setReactError(null);
    // Photos that failed (offline, say) are asked for again with the posts.
    retryFailedMedia();
    void tl.refresh();
  };

  const { onOpenPost, onOpenAuthor } = nav;
  const renderItem = useCallback(
    ({ item }: { item: Item }) => (
      <Row
        client={client}
        item={item}
        onToggle={toggle}
        onOpenPost={onOpenPost}
        onOpenAuthor={onOpenAuthor}
      />
    ),
    [client, toggle, onOpenPost, onOpenAuthor],
  );

  const empty =
    tl.loading || nextInstead ? (
      <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />
    ) : tl.error ? (
      <ErrorState
        title={errorText(tl.error)}
        retryLabel={term('app.error.retry')}
        onRetry={refresh}
      />
    ) : kind === 'everyone' ? (
      <EmptyState
        title={term('screens.home.emptyEveryone.title')}
        body={term('screens.home.emptyEveryone.body')}
        action={{ label: term('screens.home.writePost'), onPress: nav.onCompose }}
      />
    ) : (
      <EmptyState
        title={term('screens.home.emptyFollowing.title')}
        body={term('screens.home.emptyFollowing.body')}
        action={{ label: term('screens.home.emptyFollowing.action'), onPress: nav.onFindPeople }}
      />
    );

  // Offline or failed with items loaded: they stay, with an error row where
  // the load failed (on top for a refresh, at the end for more).
  const failedMore = items.length > 0 && tl.error && tl.failed === 'more' ? tl.error : null;
  const failedRefresh = items.length > 0 && tl.error && tl.failed !== 'more' ? tl.error : null;
  const footer = failedMore ? (
    <LoadError testID="feed-more-error" code={failedMore} onRetry={() => void tl.loadMore()} />
  ) : tl.hasMore && items.length > 0 ? (
    <ActivityIndicator className="py-4" accessibilityLabel={t('screens.home.loadMore')} />
  ) : null;

  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      {reactError ? (
        <Text tone="destructive" accessibilityRole="alert" className="px-4 py-2">
          {errorText(reactError)}
        </Text>
      ) : null}
      <FlashList
        testID="home-feed"
        data={items}
        keyExtractor={(i) => i.id}
        getItemType={itemType}
        renderItem={renderItem}
        // Newest first: new posts come in on top after a refresh, and the
        // list shows them rather than holding the old first post in view.
        maintainVisibleContentPosition={{ disabled: true }}
        ItemSeparatorComponent={Gap}
        ListHeaderComponent={
          <View className="gap-3 pb-3">
            <Header onCompose={nav.onCompose} onEvents={nav.onEvents} />
            <Tabs
              value={kind}
              onValueChange={(v) => {
                setReactError(null);
                setKind(v === 'following' ? 'following' : 'everyone');
              }}
              tabs={TABS}
              className="px-4"
            >
              {null}
            </Tabs>
            {posted ? <PostedNote created={posted} /> : null}
            {failedRefresh ? (
              <LoadError testID="feed-refresh-error" code={failedRefresh} onRetry={refresh} />
            ) : null}
          </View>
        }
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingBottom: 24 }}
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (tl.failed !== 'more' && tl.hasMore) void tl.loadMore();
        }}
        refreshing={tl.refreshing}
        onRefresh={refresh}
      />
    </View>
  );
}

export function HomeFeed({ client, ...nav }: Props) {
  if (client) return <Timeline client={client} {...nav} />;
  return (
    <View className="flex-1 gap-4 bg-background dark:bg-background-dark">
      <Header onCompose={nav.onCompose} onEvents={nav.onEvents} />
      <Text tone="muted" className="px-4">
        {errorText('unavailable')}
      </Text>
    </View>
  );
}
