// A post in a private group the caller isn't in: the group's card instead of
// the post, with Join (an open group) or Ask to join (one that approves
// members). Joining shows the post at once; a request says it was sent. A
// group that can't be read says why, with Try again; one not found keeps
// the private note alone.
import { getGroup, type GroupView } from '@kv/groups';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { GroupSummary } from '@kv/groups/native';
import { JoinButton } from '@/groups/JoinButton';
import { useAvatarUrls } from '@/media/avatars';

type Props = { client: Client; groupId: string; onJoined: () => void };

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; group: GroupView };

export function PrivateGroupCard({ client, groupId, onJoined }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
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

  return (
    <View className="gap-4">
      {intro}
      <GroupSummary
        testID="private-group-card"
        group={group}
        photoUri={group.photoMediaId ? photo(group.photoMediaId) : null}
      >
        <JoinButton
          client={client}
          group={group}
          // Joined shows the post; a request reads the card again to show it.
          onJoined={(result) => (result === 'joined' ? onJoined() : setAttempt((a) => a + 1))}
          onWithdrawn={() => setAttempt((a) => a + 1)}
        />
      </GroupSummary>
    </View>
  );
}
