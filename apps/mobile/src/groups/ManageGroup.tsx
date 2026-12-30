// Managing a group (K58), for its organizers: its photo (GroupPhoto), join requests with
// Approve and Decline, and members with Remove (asked first in a sheet, as
// Leave is) and, for the owner, Make organizer or Remove organizer. The server
// decides who may do what; this screen only leaves out what the caller's role
// can't do. After each change it reads everything again and tells the groups
// lists, so counts and roles elsewhere don't go stale. A request another
// organizer answered, or a member already gone, also reads again, so the stale
// row goes; the buttons stay off until the new read is in.
import {
  decideJoinRequest,
  getGroup,
  listGroupMembers,
  listJoinRequests,
  removeMember,
  setOrganizer,
  type GroupMember,
  type GroupView,
  type JoinRequest,
  type MemberCursor,
} from '@kv/groups';
import { ROLE_KEYS } from '@kv/groups/native';
import type { Client, Result } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Avatar, Button, Card, ErrorState, ListRow, Sheet, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { groupsChanged } from './changed';
import { GroupPhoto } from './GroupPhoto';

import { useHiddenPeople } from '@/changes';
import { useAvatarUrls } from '@/media/avatars';

type Props = { client: Client | null; groupId: string };

type Data = {
  group: GroupView;
  requests: JoinRequest[];
  members: GroupMember[];
  next: MemberCursor | null;
};

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  // n counts reads, so each new read starts the lists afresh.
  | { kind: 'ready'; data: Data; n: number };

const organizes = (g: GroupView) => g.myRole === 'organizer' || g.myRole === 'owner';

const withPhoto = (data: Data, photoMediaId: string | null): Data => ({
  ...data,
  group: { ...data.group, photoMediaId },
});

async function load(client: Client, groupId: string): Promise<Result<Data>> {
  const group = await getGroup(client, groupId);
  if (!group.ok) return group;
  if (!organizes(group.value)) {
    return { ok: true, value: { group: group.value, requests: [], members: [], next: null } };
  }
  const [requests, members] = await Promise.all([
    listJoinRequests(client, groupId),
    listGroupMembers(client, groupId),
  ]);
  if (!requests.ok) return requests;
  if (!members.ok) return members;
  return {
    ok: true,
    value: {
      group: group.value,
      requests: requests.value,
      members: members.value.items,
      next: members.value.next,
    },
  };
}

const nameOf = (p: { hidden: boolean; name: string | null }) =>
  p.hidden ? t('screens.group.hiddenMember') : (p.name ?? t('graph.noName'));

// Refusals that mean the lists are out of date.
const STALE = new Set(['already_decided', 'not_found']);

type ReadyProps = {
  client: Client;
  data: Data;
  // Read again; `notice` is an error to show once the new read is in.
  reload: (notice?: string) => void;
  notice: string | null;
};

function Ready({ client, data, reload, notice }: ReadyProps) {
  const { group } = data;
  const owner = group.myRole === 'owner';
  const [members, setMembers] = useState({ items: data.members, next: data.next });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);
  const [removing, setRemoving] = useState<GroupMember | null>(null);
  // Set before the call, before busy disables the buttons, so a second quick
  // press sends nothing more.
  const working = useRef(false);
  const hidden = useHiddenPeople().all;
  const photo = useAvatarUrls(client, [
    ...data.requests.map((r) => r.avatarMediaId),
    ...members.items.map((m) => m.avatarMediaId),
  ]);

  const run = async (step: () => Promise<Result<unknown>>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    const res = await step();
    // On a change or a stale list, busy stays on: the new read replaces this
    // screen.
    if (res.ok) {
      groupsChanged();
      return reload();
    }
    if (STALE.has(res.code)) return reload(res.code);
    working.current = false;
    setBusy(false);
    setError(res.code);
  };

  const more = async () => {
    if (!members.next || working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    const res = await listGroupMembers(client, group.id, members.next);
    working.current = false;
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setMembers({ items: [...members.items, ...res.value.items], next: res.value.next });
  };

  const avatar = (name: string, id: string | null) => (
    <Avatar name={name} uri={(id && photo(id)) || undefined} size="sm" />
  );

  if (!organizes(group)) return <Text tone="muted">{t('screens.groupManage.notOrganizer')}</Text>;

  return (
    <View className="gap-4">
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      <Text variant="title" accessibilityRole="header">
        {t('screens.groupManage.requests')}
      </Text>
      {data.requests.length === 0 ? (
        <Text tone="muted">{t('screens.groupManage.noRequests')}</Text>
      ) : null}
      {data.requests.map((r) => {
        const name = nameOf(r);
        return (
          <Card key={r.id}>
            <ListRow title={name} leading={avatar(name, r.avatarMediaId)} />
            <View className="flex-row flex-wrap gap-2">
              <Button
                variant="secondary"
                label={term('screens.groupManage.approve')}
                accessibilityLabel={t('screens.groupManage.approveName', { name })}
                disabled={busy}
                onPress={() => void run(() => decideJoinRequest(client, r.id, true))}
              />
              <Button
                variant="ghost"
                label={term('screens.groupManage.decline')}
                accessibilityLabel={t('screens.groupManage.declineName', { name })}
                disabled={busy}
                onPress={() => void run(() => decideJoinRequest(client, r.id, false))}
              />
            </View>
          </Card>
        );
      })}
      <Text variant="title" accessibilityRole="header">
        {t('screens.groupManage.members')}
      </Text>
      {members.items.map((m) => {
        if (hidden.has(m.id)) return null;
        const name = nameOf(m);
        const role = t(ROLE_KEYS[m.role]);
        const row = (
          <ListRow
            title={name}
            subtitle={role}
            accessibilityLabel={`${name}, ${role}`}
            leading={avatar(name, m.avatarMediaId)}
          />
        );
        const removable = m.role === 'member' || (owner && m.role === 'organizer');
        if (!removable) return <Card key={m.id}>{row}</Card>;
        const organizer = m.role === 'organizer';
        return (
          <Card key={m.id}>
            {row}
            <View className="flex-row flex-wrap gap-2">
              {owner ? (
                <Button
                  variant="secondary"
                  label={term(
                    organizer
                      ? 'screens.groupManage.removeOrganizer'
                      : 'screens.groupManage.makeOrganizer',
                  )}
                  accessibilityLabel={t(
                    organizer
                      ? 'screens.groupManage.removeOrganizerName'
                      : 'screens.groupManage.makeOrganizerName',
                    { name },
                  )}
                  disabled={busy}
                  onPress={() => void run(() => setOrganizer(client, group.id, m.id, !organizer))}
                />
              ) : null}
              <Button
                variant="destructive"
                label={term('screens.groupManage.remove')}
                accessibilityLabel={t('screens.groupManage.removeName', { name })}
                disabled={busy}
                onPress={() => setRemoving(m)}
              />
            </View>
          </Card>
        );
      })}
      {members.next ? (
        <Button
          variant="secondary"
          label={term('screens.group.moreMembers')}
          disabled={busy}
          onPress={() => void more()}
        />
      ) : null}
      <Sheet
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={term('screens.groupManage.removeTitle', {
          name: removing ? nameOf(removing) : '',
          group: group.name,
        })}
        description={term('screens.groupManage.removeBody')}
      >
        <Button
          testID="manage-remove-confirm"
          variant="destructive"
          label={term('screens.groupManage.remove')}
          disabled={busy}
          onPress={() => {
            const target = removing;
            setRemoving(null);
            if (target) void run(() => removeMember(client, group.id, target.id));
          }}
        />
        <Button
          variant="ghost"
          label={term('screens.group.cancel')}
          onPress={() => setRemoving(null)}
        />
      </Sheet>
    </View>
  );
}

export function ManageGroup({ client, groupId }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // How often the photo was set here, and the last one if it's known. A read
  // that began before that has the old photo.
  const photo = useRef<{ sets: number; id?: string | null }>({ sets: 0 });

  useEffect(() => {
    if (!client) return;
    let live = true;
    const { sets } = photo.current;
    void load(client, groupId).then((res) => {
      if (!live) return;
      const { id } = photo.current;
      const old = photo.current.sets !== sets && id !== undefined;
      const value = res.ok ? (old ? withPhoto(res.value, id) : res.value) : null;
      setState((s) =>
        value
          ? { kind: 'ready', data: value, n: s.kind === 'ready' ? s.n + 1 : 0 }
          : { kind: 'error', code: res.ok ? 'unknown' : res.code },
      );
    });
    return () => {
      live = false;
    };
  }, [client, groupId, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setNotice(null);
          setState({ kind: 'loading' });
          setAttempt((a) => a + 1);
        }}
      />
    );
  }
  const { group } = state.data;
  // These change the photo alone: the lists, and what is being done in them, stay.
  const photoSet = (id: string | null) => {
    photo.current = { sets: photo.current.sets + 1, id };
    setState((s) => (s.kind === 'ready' ? { ...s, data: withPhoto(s.data, id) } : s));
  };
  const photoUnsure = async () => {
    const sets = photo.current.sets + 1;
    photo.current = { sets };
    const res = await getGroup(client, groupId);
    if (res.ok && photo.current.sets === sets) photoSet(res.value.photoMediaId);
  };
  return (
    <View className="gap-4">
      {organizes(group) ? (
        <>
          <Text variant="heading" accessibilityRole="header">
            {group.name}
          </Text>
          {/* Outside Ready, which starts afresh with each read, so an upload goes on. */}
          <GroupPhoto
            client={client}
            group={group}
            onSet={photoSet}
            onUnsure={() => void photoUnsure()}
          />
        </>
      ) : null}
      <Ready
        key={state.n}
        client={client}
        data={state.data}
        notice={notice}
        reload={(code) => {
          setNotice(code ?? null);
          setAttempt((a) => a + 1);
        }}
      />
    </View>
  );
}
