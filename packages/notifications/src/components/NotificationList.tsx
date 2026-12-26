import { ageText } from '@kv/content/native';
import { ok, type Client, type Result } from '@kv/kernel';
import { errorText, shownLabel, t, term, type TermRef } from '@kv/localization';
import { Badge, Button, EmptyState, ErrorState, ListRow, Text } from '@kv/ui/native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';

import {
  listNotifications,
  markSeen,
  NOTIFICATION_PAGE,
  type Notification,
  type NotificationPage,
  type NotificationTarget,
} from '../index';

export type NotificationListProps = {
  /** Null in a build with no backend: an error shows instead of the list. */
  client: Client | null;
  onOpen: (target: NotificationTarget) => void;
  /** Whom I just blocked or muted: what they did is left out at once, as the server does. */
  hidden?: ReadonlySet<string>;
  /** For tests: the time that "5 min ago" counts from. */
  now?: Date;
};

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | {
      kind: 'ready';
      items: Notification[];
      cursor?: string;
      more: 'idle' | 'busy' | string;
      /** When the list opened: a row seen since then is still New. */
      openedAt: number;
    };

/** One page, carrying on past pages that hold nothing this build shows. */
async function fill(client: Client, cursor?: string): Promise<Result<NotificationPage>> {
  const first = await listNotifications(client, cursor);
  let page = first;
  const items: Notification[] = [];
  for (let tries = 0; page.ok; tries++) {
    items.push(...page.value.items);
    if (items.length > 0 || !page.value.cursor || tries === 5) break;
    page = await listNotifications(client, page.value.cursor);
  }
  if (!first.ok || !page.ok) return page;
  return ok({ ...first.value, items, cursor: page.value.cursor });
}

const NOBODY: ReadonlySet<string> = new Set();
// Page claims show whoever made them (notifications.list_notifications).
const isClaim = (n: Notification) => n.type === 'claim_submitted' || n.type === 'claim_decided';

const isNew = (n: Notification, openedAt: number) =>
  n.seenAt === null || Date.parse(n.seenAt) >= openedAt;

function sentenceKey({ type, variant }: Notification) {
  switch (type) {
    case 'claim_decided':
      return variant === 'approved' ? 'claim_decided_approved' : 'claim_decided_rejected';
    case 'join_answer':
      return variant === 'approved' ? 'join_answer_approved' : 'join_answer_declined';
    case 'content_hidden':
      return variant === 'post' ? 'content_hidden_post' : 'content_hidden_comment';
    default:
      return type;
  }
}

/** The sentence for a notification, in the UI language, with the actor's name. */
function sentence(n: Notification): TermRef {
  return term(`notifications.types.${sentenceKey(n)}`, {
    name: n.actor?.name ?? t('notifications.someone'),
  });
}

const Separator = () => <View className="h-2" />;

/**
 * My notifications, newest first, 20 at a time. Opening the list marks what
 * it shows seen; the New markers stay until the next visit. A tap opens the
 * subject, whose own screen says when it is no longer available.
 */
export function NotificationList({ client, onOpen, hidden = NOBODY, now }: NotificationListProps) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [shownFor, setShownFor] = useState(client);
  const [attempt, setAttempt] = useState(0);
  // One load of more at a time; gen drops answers for an earlier client or attempt.
  const loading = useRef(false);
  const gen = useRef(0);
  if (shownFor !== client) {
    setShownFor(client);
    setState({ kind: 'loading' });
  }

  useEffect(() => {
    if (!client) return;
    let live = true;
    const openedAt = Date.now();
    void fill(client).then((res) => {
      if (!live) return;
      if (!res.ok) return setState({ kind: 'error', code: res.code });
      setState({ kind: 'ready', ...res.value, more: 'idle', openedAt });
      // Seen up to the newest row the server sent; nothing to report if it fails.
      const { newestId, anyUnseen } = res.value;
      if (anyUnseen && newestId) void markSeen(client, newestId);
    });
    return () => {
      live = false;
      gen.current += 1;
      loading.current = false;
    };
  }, [client, attempt]);

  const more = useCallback(async () => {
    if (!client || state.kind !== 'ready' || !state.cursor || loading.current) return;
    const mine = gen.current;
    loading.current = true;
    setState((s) => (s.kind === 'ready' ? { ...s, more: 'busy' } : s));
    const res = await fill(client, state.cursor);
    if (gen.current !== mine) return;
    loading.current = false;
    setState((s) =>
      s.kind !== 'ready'
        ? s
        : res.ok
          ? {
              ...s,
              items: [...s.items, ...res.value.items],
              cursor: res.value.cursor,
              more: 'idle',
            }
          : { ...s, more: res.code },
    );
  }, [client, state]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  if (state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setState({ kind: 'loading' });
          setAttempt((a) => a + 1);
        }}
      />
    );
  }

  const at = now ?? new Date();
  const footer =
    state.more === 'busy' ? (
      <ActivityIndicator className="py-4" accessibilityLabel={t('app.loading')} />
    ) : state.more !== 'idle' ? (
      <View className="items-center gap-2 py-4">
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(state.more)}
        </Text>
        <Button variant="secondary" label={term('app.error.retry')} onPress={() => void more()} />
      </View>
    ) : undefined;

  return (
    <FlatList
      testID="notification-list"
      data={state.items.filter((n) => isClaim(n) || !n.actor || !hidden.has(n.actor.id))}
      keyExtractor={(n) => n.id}
      initialNumToRender={NOTIFICATION_PAGE}
      contentContainerClassName="gap-0 p-4"
      ListEmptyComponent={
        <EmptyState
          title={term('notifications.empty.title')}
          body={term('notifications.empty.body')}
        />
      }
      ListFooterComponent={footer}
      ItemSeparatorComponent={Separator}
      onEndReached={() => {
        if (state.more === 'idle') void more();
      }}
      renderItem={({ item }) => {
        const text = sentence(item);
        const time = ageText(item.createdAt, at);
        const fresh = isNew(item, state.openedAt);
        const label = [shownLabel(text), time, ...(fresh ? [t('notifications.unseen')] : [])];
        const target = item.target;
        return (
          <ListRow
            testID="notification-row"
            variant="card"
            title={text}
            subtitle={time}
            accessibilityLabel={label.join(', ')}
            onPress={target ? () => onOpen(target) : undefined}
            trailing={fresh ? <Badge label={term('notifications.unseen')} /> : undefined}
          />
        );
      }}
    />
  );
}
