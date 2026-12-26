// A group's members (K55), for its members: oldest first, with Show more. A
// profile a moderator hid shows as unavailable and doesn't open.
import { listGroupMembers, type GroupMember, type MemberCursor } from '@kv/groups';
import { ROLE_KEYS } from '@kv/groups/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Avatar, Button, ListRow, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useHiddenPeople } from '@/changes';
import { useAvatarUrls } from '@/media/avatars';

type Props = { client: Client; groupId: string; onOpenAuthor: (actorId: string) => void };

type List = { items: GroupMember[]; next: MemberCursor | null };

export function GroupMembers({ client, groupId, onOpenAuthor }: Props) {
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const hidden = useHiddenPeople().all;
  const photo = useAvatarUrls(client, list?.items.map((m) => m.avatarMediaId) ?? []);

  useEffect(() => {
    let live = true;
    void listGroupMembers(client, groupId).then((res) => {
      if (!live) return;
      setBusy(false);
      if (res.ok) setList(res.value);
      else setError(res.code);
    });
    return () => {
      live = false;
    };
  }, [client, groupId]);

  // The next page, or the first again after it failed.
  const load = async (after: MemberCursor | null, before: GroupMember[]) => {
    setBusy(true);
    setError(null);
    const res = await listGroupMembers(client, groupId, after);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setList({ items: [...before, ...res.value.items], next: res.value.next });
  };

  return (
    <View className="gap-2">
      {list?.items.map((m) => {
        if (hidden.has(m.id)) return null;
        const name = m.hidden ? t('screens.group.hiddenMember') : (m.name ?? t('graph.noName'));
        const role = t(ROLE_KEYS[m.role]);
        return (
          <ListRow
            key={m.id}
            variant="card"
            title={name}
            subtitle={role}
            accessibilityLabel={`${name}, ${role}`}
            leading={
              <Avatar
                name={name}
                uri={(m.avatarMediaId && photo(m.avatarMediaId)) || undefined}
                size="sm"
              />
            }
            onPress={m.hidden ? undefined : () => onOpenAuthor(m.id)}
          />
        );
      })}
      {busy ? <ActivityIndicator accessibilityLabel={t('app.loading')} /> : null}
      {error ? (
        <View className="items-center gap-2">
          <Text tone="destructive" accessibilityRole="alert" className="text-center">
            {errorText(error)}
          </Text>
          <Button
            variant="secondary"
            label={term('app.error.retry')}
            onPress={() => void load(list?.next ?? null, list?.items ?? [])}
          />
        </View>
      ) : list?.next && !busy ? (
        <Button
          testID="group-members-more"
          variant="secondary"
          label={term('screens.group.moreMembers')}
          onPress={() => void load(list.next, list.items)}
        />
      ) : null}
    </View>
  );
}
