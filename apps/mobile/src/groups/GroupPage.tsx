// A group's page (K55): its card, Join or Leave, Write a post, the group
// timeline, and the member list for members. What the caller may do comes
// from the group view, so this screen decides nothing itself. A private group
// shows a non-member its card and Join only. Organizers and the owner get
// Manage group (K58) and Review reports (K89); the page reads again when the
// groups change.
import { getGroup, leave, type GroupView } from '@kv/groups';
import { GroupSummary } from '@kv/groups/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, EmptyState, ErrorState, Sheet, Tabs, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { groupsChanged, useGroupsVersion } from './changed';
import { GroupMembers } from './GroupMembers';
import { JoinButton } from './JoinButton';

import { ProfilePosts } from '@/actor/ProfilePosts';
import { usePostedNotice } from '@/compose/posted';
import { useAvatarUrls } from '@/media/avatars';

type Props = {
  client: Client | null;
  groupId: string;
  onOpenPost: (id: string) => void;
  onOpenAuthor: (actorId: string) => void;
  /** Opens the composer with this group chosen. */
  onCompose: (groupId: string) => void;
  /** Opens the management screen; offered to organizers and the owner. */
  onManage: (groupId: string) => void;
  /** Opens the group's reports (K89); offered to organizers and the owner. */
  onReports: (groupId: string) => void;
};

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; group: GroupView };

const TABS = [
  { value: 'posts', label: term('screens.group.posts') },
  { value: 'members', label: term('screens.group.members') },
];

function Ready({
  client,
  group,
  reload,
  ...nav
}: Omit<Props, 'client' | 'groupId'> & { client: Client; group: GroupView; reload: () => void }) {
  const [tab, setTab] = useState('posts');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photo = useAvatarUrls(client, [group.photoMediaId]);
  // A post just sent from the composer: read the timeline again to show it.
  const posted = usePostedNotice();

  const doLeave = async () => {
    setAsking(false);
    setBusy(true);
    setError(null);
    const res = await leave(client, group.id);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    groupsChanged();
    reload();
  };

  const posts = (
    <ProfilePosts
      key={posted?.id ?? 'none'}
      client={client}
      kind="group"
      id={group.id}
      onOpenPost={nav.onOpenPost}
      onOpenAuthor={nav.onOpenAuthor}
    />
  );

  return (
    <View className="gap-4">
      <GroupSummary
        group={group}
        photoUri={group.photoMediaId ? photo(group.photoMediaId) : null}
        heading
      >
        {group.may.post ? (
          <Button
            testID="group-write"
            label={term('screens.group.write')}
            onPress={() => nav.onCompose(group.id)}
          />
        ) : null}
        {group.myRole === 'organizer' || group.myRole === 'owner' ? (
          <>
            <Button
              testID="group-manage"
              variant="secondary"
              label={term('screens.group.manage')}
              onPress={() => nav.onManage(group.id)}
            />
            <Button
              testID="group-reports"
              variant="secondary"
              label={term('screens.group.reports')}
              onPress={() => nav.onReports(group.id)}
            />
          </>
        ) : null}
        <JoinButton client={client} group={group} onJoined={reload} onWithdrawn={reload} />
        {group.may.leave ? (
          <Button
            testID="group-leave"
            variant="secondary"
            label={term('screens.group.leave')}
            disabled={busy}
            onPress={() => setAsking(true)}
          />
        ) : null}
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
      </GroupSummary>
      <Sheet
        open={asking}
        onOpenChange={setAsking}
        title={term('screens.group.leaveTitle', { name: group.name })}
        description={term('screens.group.leaveBody')}
      >
        <Button
          testID="group-leave-confirm"
          variant="destructive"
          label={term('screens.group.leave')}
          disabled={busy}
          onPress={() => void doLeave()}
        />
        <Button
          variant="ghost"
          label={term('screens.group.cancel')}
          onPress={() => setAsking(false)}
        />
      </Sheet>
      {!group.may.read ? (
        <Text tone="muted">{errorText('private_group')}</Text>
      ) : group.may.seeMembers ? (
        <Tabs value={tab} onValueChange={setTab} tabs={TABS}>
          {tab === 'members' ? (
            <GroupMembers client={client} groupId={group.id} onOpenAuthor={nav.onOpenAuthor} />
          ) : (
            posts
          )}
        </Tabs>
      ) : (
        posts
      )}
    </View>
  );
}

export function GroupPage({ client, groupId, ...nav }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const version = useGroupsVersion();

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getGroup(client, groupId).then((res) => {
      if (!live) return;
      if (res.ok) setState({ kind: 'ready', group: res.value });
      else if (res.code === 'not_found') setState({ kind: 'missing' });
      else setState({ kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, groupId, attempt, version]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'missing') return <EmptyState title={term('screens.group.missing')} />;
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
  return (
    <Ready client={client} group={state.group} reload={() => setAttempt((a) => a + 1)} {...nav} />
  );
}
