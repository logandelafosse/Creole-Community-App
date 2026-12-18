// The post screen (K54): the post, its comments and a comment box. A post
// that is gone says so; one in a private group the caller isn't in shows the
// group's card, with Join.
import Ionicons from '@expo/vector-icons/Ionicons';
import { CommentItem, FeedItem } from '@kv/content/native';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Button, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActingAsChips, useActingAs } from './ActingAs';
import { PrivateGroupCard } from './PrivateGroupCard';
import { usePostDetail } from './usePostDetail';

import { useMediaUrls } from '@/media/avatars';

type Nav = {
  onBack: () => void;
  onOpenAuthor: (actorId: string) => void;
};

type Props = Nav & { client: Client | null; postId: string };

const Separator = () => <View className="h-2" />;

function Header({ onBack }: Pick<Nav, 'onBack'>) {
  const scheme = useColorScheme();
  const title = term('screens.post.title');
  return (
    <View className="flex-row items-center gap-1 px-2.5 pb-1.5 pt-2">
      <Pressable
        testID="post-back"
        accessibilityRole="button"
        accessibilityLabel={t('screens.post.back')}
        onPress={onBack}
        className="min-h-11 min-w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
      >
        <Ionicons name="chevron-back" size={26} color={color('foreground', scheme)} />
      </Pressable>
      <Text variant="heading" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
    </View>
  );
}

function Detail({ client, postId, onBack, onOpenAuthor }: Props & { client: Client }) {
  const d = usePostDetail(client, postId);
  const actingAs = useActingAs(client);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  // Set at once on Send, so a second press before the screen draws is ignored.
  const busy = useRef(false);

  const ready = d.state.kind === 'ready' ? d.state : null;
  const avatarIds = ready
    ? [ready.post.author, ...ready.comments.map((c) => c.author)].map((a) => a.avatarMediaId)
    : [];
  const avatar = useMediaUrls(client, avatarIds, 'thumb');
  const photo = useMediaUrls(client, ready?.post.photoMediaIds ?? [], 'feed');
  const avatarOf = (media: string | null) => (media ? avatar(media) : null);

  if (d.state.kind === 'loading') {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  if (d.state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(d.state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={d.retry}
      />
    );
  }
  if (d.state.kind === 'gone') {
    return (
      <EmptyState
        title={term('screens.post.goneTitle')}
        body={term('screens.post.goneBody')}
        action={{ label: term('screens.post.back'), onPress: onBack }}
      />
    );
  }
  if (d.state.kind === 'private_group') {
    return (
      <View className="px-4 pt-2">
        <PrivateGroupCard client={client} groupId={d.state.groupId} onJoined={d.retry} />
      </View>
    );
  }

  const { post, comments, next } = d.state;
  const postAuthor = post.author;

  const send = async () => {
    const text = draft.trim();
    const as = actingAs.chosen;
    if (!text || !as || busy.current) return;
    busy.current = true;
    setSending(true);
    const done = await d.addComment(text, as);
    busy.current = false;
    setSending(false);
    if (done) setDraft('');
  };

  const header = (
    <View className="gap-3 pb-3">
      <FeedItem
        post={post}
        author={postAuthor}
        avatarUri={avatarOf(postAuthor.avatarMediaId)}
        photoUri={photo}
        onToggleLike={() => void d.toggleLike({ type: 'post', id: post.id })}
        onOpenAuthor={() => onOpenAuthor(post.authorActorId)}
      />
      {d.actionError ? (
        <Text tone="destructive" accessibilityRole="alert" className="px-4">
          {errorText(d.actionError)}
        </Text>
      ) : null}
      <Text
        variant="title"
        accessibilityRole="header"
        accessibilityLabel={shownLabel(term('screens.post.comments'))}
        className="px-4"
      >
        <ShownText value={term('screens.post.comments')} />
      </Text>
    </View>
  );

  const footer = d.moreError ? (
    <View testID="comments-more-error" className="items-center gap-2 px-6 py-4">
      <Text tone="destructive" accessibilityRole="alert" className="text-center">
        {errorText(d.moreError)}
      </Text>
      <Button
        variant="secondary"
        label={term('app.error.retry')}
        onPress={() => void d.loadMore()}
      />
    </View>
  ) : next ? (
    <View className="items-center px-4 py-3">
      <Button
        testID="comments-more"
        variant="secondary"
        label={term('screens.post.moreComments')}
        disabled={d.loadingMore}
        onPress={() => void d.loadMore()}
      />
    </View>
  ) : undefined;

  const canSend = draft.trim() !== '' && !!actingAs.chosen && !sending;

  return (
    <KeyboardAvoidingView
      className="flex-1"
      // Padding on both: Android draws edge to edge (SDK 58), so the window no
      // longer shrinks for the keyboard. The view sits inside the safe area, so
      // the keyboard's overlap already leaves out the bottom inset.
      behavior="padding"
    >
      <FlatList
        testID="post-comments"
        data={comments}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => (
          <CommentItem
            comment={item}
            avatarUri={avatarOf(item.author.avatarMediaId)}
            onToggleLike={() => void d.toggleLike({ type: 'comment', id: item.id })}
            onOpenAuthor={() => onOpenAuthor(item.authorActorId)}
          />
        )}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text tone="muted" className="px-4">
            <ShownText value={term('screens.post.noComments')} />
          </Text>
        }
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingBottom: 16 }}
        refreshControl={
          <RefreshControl refreshing={d.refreshing} onRefresh={() => void d.refresh()} />
        }
      />
      <View
        className="gap-2 rounded-t-sheet bg-card px-3 pb-3 pt-2.5 dark:bg-card-dark"
        style={softShadow}
      >
        <ActingAsChips actingAs={actingAs} />
        {actingAs.error ? (
          <View className="flex-row items-center gap-2">
            <Text tone="destructive" accessibilityRole="alert" className="flex-1">
              {errorText(actingAs.error)}
            </Text>
            <Button variant="ghost" label={term('app.error.retry')} onPress={actingAs.retry} />
          </View>
        ) : null}
        <View className="flex-row items-end gap-2">
          <View className="flex-1">
            <Input
              testID="comment-input"
              label={term('screens.post.addComment')}
              value={draft}
              onChangeText={setDraft}
              multiline
            />
          </View>
          <Button
            testID="comment-send"
            label={term('screens.post.send')}
            disabled={!canSend}
            onPress={() => void send()}
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

export function PostDetail({ client, ...props }: Props) {
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <Header onBack={props.onBack} />
      {client ? (
        <Detail client={client} {...props} />
      ) : (
        <Text tone="muted" className="px-4">
          {errorText('unavailable')}
        </Text>
      )}
    </SafeAreaView>
  );
}
