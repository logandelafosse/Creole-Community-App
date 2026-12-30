import { shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Avatar, ListRow, Text } from '@kv/ui/native';
import { View } from 'react-native';

import { ProfessionNames } from './ProfessionNames';

import type { PersonCard } from '../people';

export type PersonRowProps = {
  person: PersonCard;
  /** The profile photo; the app supplies it (actors may not use media). */
  photoUri?: string | null;
  onOpen: () => void;
};

/** How well they know Kouri-Vini, or just the language when they don't say. */
function kouriVini({ kvLevel, languages }: PersonCard) {
  if (kvLevel) return term('profile.levelLine', { level: t(`profile.levels.${kvLevel}`) });
  return languages.includes('lou') ? term('profile.spoken.lou') : null;
}

/** A member in Find people: name, work, place and Kouri-Vini, as one button. */
export function PersonRow({ person, photoUri, onOpen }: PersonRowProps) {
  const language = kouriVini(person);
  const label = [
    person.name,
    ...person.professions.map((p) => shownLabel(term(`profile.professions.${p}`))),
    person.place,
    language ? shownLabel(language) : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <ListRow
      testID={`person-${person.id}`}
      variant="card"
      title={person.name}
      accessibilityLabel={label}
      onPress={onOpen}
      leading={
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Avatar name={person.name} uri={photoUri ?? undefined} />
        </View>
      }
      details={
        <>
          <Text variant="caption">
            <ProfessionNames codes={person.professions} />
          </Text>
          {person.place ? (
            <Text variant="caption" tone="muted">
              {person.place}
            </Text>
          ) : null}
          {language ? (
            <Text variant="caption" tone="muted">
              <ShownText value={language} />
            </Text>
          ) : null}
        </>
      }
    />
  );
}
