// A group's card (K55): photo, name, public or private, members, my role and
// description. The group page puts its actions under it; with onOpen it is a
// list row that opens the group.
import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Avatar, Card, Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { Pressable, useColorScheme, View } from 'react-native';

import type { GroupCard, Role } from '../index';

export type GroupSummaryProps = {
  group: GroupCard;
  /** The group's photo; the app supplies it (groups may not use media). */
  photoUri?: string | null;
  /** The name is the screen's heading (the group page). */
  heading?: boolean;
  /** Makes the card one button that opens the group, as in a list. */
  onOpen?: () => void;
  testID?: string;
  children?: ReactNode;
};

/** The catalog key that names each role. */
export const ROLE_KEYS = {
  member: 'groups.role.member',
  organizer: 'groups.role.organizer',
  owner: 'groups.role.owner',
} as const satisfies Record<Role, string>;

export function GroupSummary({
  group,
  photoUri,
  heading = false,
  onOpen,
  testID,
  children,
}: GroupSummaryProps) {
  const scheme = useColorScheme();
  const kind = term(group.visibility === 'private' ? 'groups.card.private' : 'groups.card.public');
  const facts: TermRef[] = [
    term('groups.card.members', { count: group.memberCount }),
    ...(group.myRole ? [term(ROLE_KEYS[group.myRole])] : []),
  ];
  const body = (
    <>
      <View className="flex-row items-center gap-3">
        <Avatar name={group.name} uri={photoUri ?? undefined} size={onOpen ? 'md' : 'lg'} />
        <View className="min-w-0 flex-1 gap-1">
          <Text
            variant={heading ? 'heading' : 'title'}
            accessibilityRole={heading ? 'header' : undefined}
          >
            {group.name}
          </Text>
          <View className="flex-row flex-wrap items-center gap-2">
            <View
              accessible={!onOpen}
              accessibilityLabel={shownLabel(kind)}
              className="bg-muted dark:bg-muted-dark flex-row items-center gap-1 rounded-full px-2.5 py-0.5"
            >
              {group.visibility === 'private' ? (
                <Ionicons name="lock-closed" size={14} color={color('foreground', scheme)} />
              ) : null}
              <Text variant="caption" className="font-body-bold">
                <ShownText value={kind} />
              </Text>
            </View>
            {facts.map((fact) => (
              <Text key={fact.k} variant="caption" tone="muted">
                <ShownText value={fact} />
              </Text>
            ))}
          </View>
        </View>
      </View>
      {group.description ? (
        <Text
          tone={onOpen ? 'muted' : undefined}
          // a11y-allow-line-cut: description, cut only on a row that opens the group; the row's name leaves it out, and the group page shows it in full
          numberOfLines={onOpen ? 2 : undefined}
        >
          {group.description}
        </Text>
      ) : null}
      {children}
    </>
  );
  if (!onOpen) {
    return (
      <Card testID={testID} className="gap-3">
        {body}
      </Card>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[group.name, kind, ...facts].map(shownLabel).join(', ')}
      onPress={onOpen}
      style={softShadow}
      className="rounded-card bg-card dark:bg-card-dark min-h-16 w-full gap-3 p-4 active:scale-[0.97]"
    >
      {body}
    </Pressable>
  );
}
