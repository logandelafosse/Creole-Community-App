// A profile's groups (K55): the groups the actor is in that I may know about,
// public ones and ones we share, as the server lists them.
import { listActorGroups, type GroupCard } from '@kv/groups';
import { GroupRow } from '@kv/groups/native';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useGroupsVersion } from '@/groups/changed';
import { useAvatarUrls } from '@/media/avatars';

type Props = { client: Client; actorId: string; onOpenGroup: (id: string) => void };

export function ProfileGroups({ client, actorId, onOpenGroup }: Props) {
  const [groups, setGroups] = useState<GroupCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A join or leave on a group page reads the list again.
  const changes = useGroupsVersion();
  const photo = useAvatarUrls(client, groups?.map((g) => g.photoMediaId) ?? []);
  const title = term('screens.actor.groupsTitle');

  useEffect(() => {
    let live = true;
    void listActorGroups(client, actorId).then((res) => {
      if (!live) return;
      setGroups(res.ok ? res.value : null);
      setError(res.ok ? null : res.code);
    });
    return () => {
      live = false;
    };
  }, [client, actorId, attempt, changes]);

  return (
    <View className="gap-3">
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
      {error ? (
        <View className="items-center gap-2">
          <Text tone="destructive" accessibilityRole="alert" className="text-center">
            {errorText(error)}
          </Text>
          <Button
            testID="profile-groups-retry"
            variant="secondary"
            label={term('app.error.retry')}
            onPress={() => {
              setError(null);
              setAttempt((a) => a + 1);
            }}
          />
        </View>
      ) : !groups ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : groups.length === 0 ? (
        <Text tone="muted">
          <ShownText value={term('screens.actor.groupsEmpty')} />
        </Text>
      ) : (
        <View className="-mx-1 gap-3">
          {groups.map((g) => (
            <GroupRow
              key={g.id}
              group={g}
              photoUri={g.photoMediaId ? photo(g.photoMediaId) : null}
              onOpen={() => onOpenGroup(g.id)}
            />
          ))}
        </View>
      )}
    </View>
  );
}
