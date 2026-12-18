import { shownLabel, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { softShadow } from '@kv/ui';
import { Avatar, Text } from '@kv/ui/native';
import { Pressable, View } from 'react-native';

import type { GroupCard, Role } from '../index';

export type GroupRowProps = {
  group: GroupCard;
  /** The group's photo; the app supplies it (groups may not use media). */
  photoUri?: string | null;
  onOpen: () => void;
};

const ROLE_KEYS = {
  member: 'groups.role.member',
  organizer: 'groups.role.organizer',
  owner: 'groups.role.owner',
} as const satisfies Record<Role, string>;

/** A group in a list: photo, name, public or private, members, my role, description. */
export function GroupRow({ group, photoUri, onOpen }: GroupRowProps) {
  const facts: TermRef[] = [
    term(group.visibility === 'private' ? 'groups.card.private' : 'groups.card.public'),
    term('groups.card.members', { count: group.memberCount }),
    ...(group.myRole ? [term(ROLE_KEYS[group.myRole])] : []),
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[group.name, ...facts.map(shownLabel)].join(', ')}
      onPress={onOpen}
      style={softShadow}
      className="rounded-card bg-card dark:bg-card-dark min-h-16 w-full flex-row gap-3 p-4 active:scale-[0.97]"
    >
      <Avatar name={group.name} uri={photoUri ?? undefined} size="md" />
      <View className="min-w-0 flex-1 gap-1">
        <Text variant="title">{group.name}</Text>
        <View className="flex-row flex-wrap items-center gap-2">
          {facts.map((fact, i) => (
            <Text
              key={fact.k}
              variant="caption"
              tone={i === 0 ? undefined : 'muted'}
              className={
                i === 0
                  ? 'bg-muted font-body-bold dark:bg-muted-dark rounded-full px-2.5 py-0.5'
                  : undefined
              }
            >
              <ShownText value={fact} />
            </Text>
          ))}
        </View>
        {group.description ? (
          <Text tone="muted" numberOfLines={2}>
            {group.description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
