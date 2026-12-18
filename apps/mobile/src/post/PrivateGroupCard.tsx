// A post in a private group the caller isn't in: the group's card instead of
// the post, with Join (an open group) or Ask to join (one that approves
// members). Joining shows the post at once; a request says it was sent. A
// group that can't be read says why, with Try again; one not found keeps
// the private note alone.
import Ionicons from '@expo/vector-icons/Ionicons';
import { getGroup, join, type GroupView } from '@kv/groups';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color } from '@kv/ui';
import { Avatar, Button, Card, EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, useColorScheme, View } from 'react-native';

import { useAvatarUrls } from '@/media/avatars';

type Props = { client: Client; groupId: string; onJoined: () => void };

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; group: GroupView };

export function PrivateGroupCard({ client, groupId, onJoined }: Props) {
  const scheme = useColorScheme();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const photo = useAvatarUrls(client, state.kind === 'ready' ? [state.group.photoMediaId] : []);

  useEffect(() => {
    let live = true;
    void getGroup(client, groupId).then((res) => {
      if (!live) return;
      if (res.ok) setState({ kind: 'ready', group: res.value });
      else
        setState(
          res.code === 'not_found' ? { kind: 'missing' } : { kind: 'error', code: res.code },
        );
    });
    return () => {
      live = false;
    };
  }, [client, groupId, attempt]);

  const title = term('screens.post.privateTitle');
  const intro = (
    <View className="gap-1 px-1">
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
      <Text tone="muted" accessibilityLabel={shownLabel(term('screens.post.privateBody'))}>
        <ShownText value={term('screens.post.privateBody')} />
      </Text>
    </View>
  );

  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'missing') {
    return <EmptyState title={title} body={term('screens.post.privateBody')} />;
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

  const { group } = state;
  const ask = async () => {
    setBusy(true);
    setError(null);
    const res = await join(client, group.id);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    if (res.value === 'joined') return onJoined();
    // Read the card again: it now shows the request.
    setAttempt((a) => a + 1);
  };

  return (
    <View className="gap-4">
      {intro}
      <Card testID="private-group-card" className="gap-3">
        <View className="flex-row items-center gap-3">
          <Avatar
            name={group.name}
            uri={group.photoMediaId ? (photo(group.photoMediaId) ?? undefined) : undefined}
            size="lg"
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text variant="title">{group.name}</Text>
            <View className="flex-row flex-wrap items-center gap-2">
              <View className="flex-row items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 dark:bg-muted-dark">
                <Ionicons name="lock-closed" size={14} color={color('foreground', scheme)} />
                <Text variant="caption" className="font-body-bold">
                  <ShownText value={term('groups.card.private')} />
                </Text>
              </View>
              <Text variant="caption" tone="muted">
                <ShownText value={term('groups.card.members', { count: group.memberCount })} />
              </Text>
            </View>
          </View>
        </View>
        {group.description ? <Text>{group.description}</Text> : null}
        {group.membership === 'requested' ? (
          <Button
            testID="private-group-requested"
            variant="secondary"
            label={term('groups.card.requested')}
            disabled
          />
        ) : group.may.join ? (
          <Button
            testID="private-group-join"
            label={term(group.joinPolicy === 'open' ? 'groups.card.join' : 'groups.card.askToJoin')}
            disabled={busy}
            onPress={() => void ask()}
          />
        ) : null}
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
      </Card>
    </View>
  );
}
