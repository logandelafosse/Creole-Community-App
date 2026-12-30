import { t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Avatar, Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { ProfessionNames } from './ProfessionNames';

import type { Actor } from '../index';
import { SPOKEN_LANGUAGES, type SpokenLanguage } from '../profile';

export type ActorHeaderProps = {
  actor: Actor;
  /** Link to the profile photo, or null to show initials. */
  avatarUri?: string | null;
  /** Shown under the details, such as follow counts and buttons. */
  children?: ReactNode;
};

const isSpoken = (code: string): code is SpokenLanguage =>
  (SPOKEN_LANGUAGES as readonly string[]).includes(code);

function Pill({ tone, children }: { tone: 'language' | 'level'; children: ReactNode }) {
  return (
    <View
      className={
        tone === 'language'
          ? 'bg-success-soft dark:bg-success-soft-dark rounded-full px-3 py-1'
          : 'bg-accent-soft dark:bg-accent-soft-dark rounded-full px-3 py-1'
      }
    >
      <Text
        variant="caption"
        tone={tone === 'language' ? 'inherit' : 'default'}
        className={tone === 'language' ? 'text-success-ink dark:text-success-ink-dark' : undefined}
      >
        {children}
      </Text>
    </View>
  );
}

/**
 * Who a member or page is: photo, name, place, work, bio, the languages they
 * speak and how well they know Kouri-Vini. Fields left empty are left out.
 */
export function ActorHeader({ actor, avatarUri, children }: ActorHeaderProps) {
  const name = actor.name ?? t('profile.noName');
  const about = actor.kind === 'member' ? actor.bio : actor.description;
  const languages = actor.languages.filter(isSpoken);
  return (
    <View className="items-center gap-3" testID="actor-header">
      <Avatar name={name} uri={avatarUri ?? undefined} size="xl" />
      <Text variant="heading" accessibilityRole="header" className="text-center">
        {name}
      </Text>
      {actor.place ? (
        <Text tone="muted" className="text-center">
          {actor.place}
        </Text>
      ) : null}
      {actor.professions.length > 0 ? (
        <Text variant="label" className="text-center" testID="actor-professions">
          <ProfessionNames codes={actor.professions} />
        </Text>
      ) : null}
      {about ? <Text className="text-center">{about}</Text> : null}
      {languages.length > 0 || actor.kvLevel ? (
        <View className="flex-row flex-wrap justify-center gap-2">
          {languages.map((code) => (
            <Pill key={code} tone="language">
              <ShownText value={term(`profile.spoken.${code}`)} />
            </Pill>
          ))}
          {actor.kvLevel ? (
            <Pill tone="level">
              <ShownText value={term(`profile.levels.${actor.kvLevel}`)} />
            </Pill>
          ) : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}
