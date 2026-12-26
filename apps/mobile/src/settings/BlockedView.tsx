// The people and pages I block, on Settings (K94), each with Unblock. The
// list and its rows are graph's; this reads it and supplies the photos.
import { listBlocked, unblock, type ListedActor } from '@kv/graph';
import { BlockedList } from '@kv/graph/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { hidingChanged, moment } from '@/changes';
import { useAvatarUrls } from '@/media/avatars';

type State =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; items: ListedActor[] };

export function BlockedView({ client }: { client: Client | null }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [unblockError, setUnblockError] = useState<string | null>(null);
  // Bumped to read the list again (retry).
  const [attempt, setAttempt] = useState(0);
  const photo = useAvatarUrls(
    client,
    state.kind === 'ready' ? state.items.map((i) => i.avatarMediaId) : [],
  );

  useEffect(() => {
    if (!client) return;
    let live = true;
    void listBlocked(client).then((res) => {
      if (live)
        setState(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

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
          setAttempt((a) => a + 1);
        }}
      />
    );
  }

  const onUnblock = async (actorId: string) => {
    setUnblockError(null);
    const asked = moment();
    const res = await unblock(client, actorId);
    if (res.ok) hidingChanged(actorId, { blocking: false }, asked);
    else setUnblockError(errorText(res.code));
    return res.ok;
  };

  return (
    <View className="gap-2">
      <BlockedList items={state.items} onUnblock={onUnblock} avatarUri={photo} />
      {unblockError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {unblockError}
        </Text>
      ) : null}
    </View>
  );
}
