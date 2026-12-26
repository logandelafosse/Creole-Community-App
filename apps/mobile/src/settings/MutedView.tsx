// The people and pages I mute, on Settings, each with Unmute, a page at a
// time. A muted person leaves the lists that lead to their profile, so this is
// the way back. The list and its rows are graph's; this reads it and supplies
// the photos.
import { listMuted, unmute, type Cursor, type ListedActor } from '@kv/graph';
import { MutedList } from '@kv/graph/native';
import { useRequestGate, type Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ErrorState, Text } from '@kv/ui/native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { hidingChanged, moment } from '@/changes';
import { useAvatarUrls } from '@/media/avatars';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: ListedActor[]; next: Cursor | null };

export function MutedView({ client }: { client: Client | null }) {
  const gate = useRequestGate(client);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  // Why the last Unmute or Show more failed; the list stays as it was.
  const [actionError, setActionError] = useState<string | null>(null);
  const photo = useAvatarUrls(
    client,
    state.kind === 'ready' ? state.items.map((i) => i.avatarMediaId) : [],
  );

  const read = useCallback(() => {
    if (!client) return;
    void gate.latest(
      'list',
      () => listMuted(client),
      (res) =>
        setState(
          res.ok
            ? { kind: 'ready', items: res.value.items, next: res.value.next }
            : { kind: 'error', code: res.code },
        ),
    );
  }, [client, gate]);
  useEffect(() => read(), [read]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'error') {
    return (
      <ErrorState
        inline
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setState({ kind: 'loading' });
          read();
        }}
      />
    );
  }

  const more = (after: Cursor) => {
    setLoadingMore(true);
    setActionError(null);
    void gate.latest(
      'list',
      () => gate.shared(`after:${after.id}`, () => listMuted(client, after)),
      (res) => {
        setLoadingMore(false);
        if (!res.ok) return setActionError(errorText(res.code));
        setState({
          kind: 'ready',
          items: [...state.items, ...res.value.items],
          next: res.value.next,
        });
      },
    );
  };

  const onUnmute = async (actorId: string) => {
    setActionError(null);
    let done = false;
    await gate.serial(
      `unmute:${actorId}`,
      async () => {
        const asked = moment();
        const res = await unmute(client, actorId);
        if (res.ok) hidingChanged(actorId, { muting: false }, asked);
        return res;
      },
      (res) => {
        done = res.ok;
        if (!res.ok) setActionError(errorText(res.code));
      },
    );
    return done;
  };

  const next = state.next;
  return (
    <View className="gap-2">
      <MutedList
        items={state.items}
        onUnmute={onUnmute}
        onMore={next ? () => more(next) : undefined}
        loadingMore={loadingMore}
        avatarUri={photo}
      />
      {actionError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {actionError}
        </Text>
      ) : null}
    </View>
  );
}
