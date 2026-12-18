import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Avatar, Button, EmptyState, ErrorState, ListRow, Text } from '@kv/ui/native';
import { ActivityIndicator, View } from 'react-native';

import { useConversations, type Conversation } from '../index';
import { when } from './when';

export type ConversationListProps = {
  /** Null in a build with no backend. */
  client: Client | null;
  onOpen: (conversationId: string) => void;
  /**
   * A hook that looks up these photos and gives each one's link once known.
   * The app supplies it (messaging doesn't read media).
   */
  useAvatars?: (ids: readonly (string | null)[]) => (mediaId: string) => string | null;
};

const noPhotos = () => () => null;

const PREVIEW = 80;

function preview(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > PREVIEW ? `${line.slice(0, PREVIEW)}…` : line;
}

/** My conversations, latest first, each with its unread count. Kept live. */
export function ConversationList({ client, ...rest }: ConversationListProps) {
  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  return <Conversations client={client} {...rest} />;
}

function Conversations({
  client,
  onOpen,
  useAvatars = noPhotos,
}: ConversationListProps & { client: Client }) {
  const { items, loading, error, hasMore, refresh, loadMore } = useConversations(client);
  const avatarUri = useAvatars(items.map((c) => c.other?.avatarMediaId ?? null));
  if (loading) return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (error && items.length === 0) {
    return (
      <ErrorState
        title={errorText(error)}
        retryLabel={term('app.error.retry')}
        onRetry={() => void refresh()}
      />
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        title={term('messaging.list.emptyTitle')}
        body={term('messaging.list.emptyBody')}
      />
    );
  }
  return (
    <View className="gap-3">
      {items.map((c) => (
        <Row key={c.id} conversation={c} onPress={() => onOpen(c.id)} avatarUri={avatarUri} />
      ))}
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {hasMore ? (
        <Button
          testID="conversations-more"
          variant="secondary"
          label={term('messaging.list.more')}
          onPress={() => void loadMore()}
        />
      ) : null}
    </View>
  );
}

type RowProps = {
  conversation: Conversation;
  onPress: () => void;
  avatarUri: (mediaId: string) => string | null;
};

function Row({ conversation: c, onPress, avatarUri }: RowProps) {
  const name = c.other ? (c.other.name ?? t('messaging.noName')) : (c.title ?? '');
  // A new group chat has no message yet: no line and no time.
  const text = c.last ? preview(c.last.text) : '';
  // A direct conversation marks my own last message. The list doesn't know
  // my actor id, so a group chat shows the text alone.
  const line =
    !c.other || !c.last || c.last.senderId === c.other.id
      ? text
      : t('messaging.list.you', { text });
  const time = c.last ? when(c.last.at) : '';
  const unread = c.unreadCount > 0 ? t('messaging.list.unread', { count: c.unreadCount }) : null;
  const photo = c.other?.avatarMediaId ? avatarUri(c.other.avatarMediaId) : null;
  const kind = c.other ? null : t('messaging.list.group');
  const closed = c.closed ? t('messaging.list.closed') : null;
  return (
    <ListRow
      testID={`conversation-${c.id}`}
      variant="card"
      title={name}
      subtitle={closed ? `${closed} · ${line}` : line || undefined}
      onPress={onPress}
      accessibilityLabel={[name, kind, closed, line, time, unread].filter(Boolean).join(', ')}
      leading={<Avatar name={name} uri={photo ?? undefined} />}
      trailing={
        <View className="items-end gap-1">
          <Text variant="caption" tone="muted">
            {time}
          </Text>
          {c.unreadCount > 0 ? (
            <View
              testID={`unread-${c.id}`}
              className="bg-primary dark:bg-primary-dark min-w-7 items-center rounded-full px-2"
            >
              <Text
                variant="label"
                tone="inherit"
                className="text-primary-foreground dark:text-primary-foreground-dark"
              >
                {c.unreadCount}
              </Text>
            </View>
          ) : null}
        </View>
      }
    />
  );
}
