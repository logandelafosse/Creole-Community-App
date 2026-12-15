// A profile's followers or following list (K42), a page at a time.
import { listFollowers, listFollowing, type Cursor, type ListedActor } from '@kv/graph';
import { FollowList } from '@kv/graph/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ErrorState, Text } from '@kv/ui/native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { useAvatarUrls } from '@/media/avatars';

type Props = {
  client: Client | null;
  actorId: string;
  list: 'followers' | 'following';
  onOpen: (actorId: string) => void;
};

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: ListedActor[]; next: Cursor | null; more: boolean };

export function FollowsView({ client, actorId, list, onOpen }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const photo = useAvatarUrls(
    client,
    state.kind === 'ready' ? state.items.map((i) => i.avatarMediaId) : [],
  );
  const fetchPage = list === 'followers' ? listFollowers : listFollowing;

  // Bumped to read the first page again (retry).
  const [attempt, setAttempt] = useState(0);
  const first = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void fetchPage(client, actorId).then((res) => {
      if (!live) return;
      setState(
        res.ok
          ? { kind: 'ready', items: res.value.items, next: res.value.next, more: false }
          : { kind: 'error', code: res.code },
      );
    });
    return () => {
      live = false;
    };
  }, [client, actorId, fetchPage, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={first}
      />
    );
  }

  const more = async () => {
    if (!state.next) return;
    setState({ ...state, more: true });
    const res = await fetchPage(client, actorId, state.next);
    setState(
      res.ok
        ? {
            kind: 'ready',
            items: [...state.items, ...res.value.items],
            next: res.value.next,
            more: false,
          }
        : { ...state, more: false },
    );
  };

  return (
    <FollowList
      items={state.items}
      emptyTitle={term(list === 'followers' ? 'graph.followersEmpty' : 'graph.followingEmpty')}
      onOpen={onOpen}
      onMore={state.next ? () => void more() : undefined}
      loadingMore={state.more}
      avatarUri={photo}
    />
  );
}
