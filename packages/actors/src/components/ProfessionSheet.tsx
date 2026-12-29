// The list of professions in a sheet, with a search that narrows it as the
// member types. The profile form picks up to three; Find people picks one.
import { shownLabel, t, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, Input, Sheet, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { PROFESSIONS, type Profession } from '../professions';

export type ProfessionSheetProps = {
  open: boolean;
  onClose: () => void;
  title: Shown;
  description?: Shown;
  selected: readonly Profession[];
  onPress: (code: Profession) => void;
  /** One choice (radio) instead of several. */
  single?: boolean;
  /** No more can be chosen; those chosen can still be taken off. */
  full?: boolean;
  /** Said under the title once `full`. */
  fullNote?: Shown;
  closeLabel: Shown;
};

/** Lower case, without accents, so what is typed matches however it's written. */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

function Choices({
  selected,
  onPress,
  single,
  full,
  title,
}: Pick<ProfessionSheetProps, 'selected' | 'onPress' | 'single' | 'full' | 'title'>) {
  const [search, setSearch] = useState('');
  const wanted = plain(search);
  const shown = PROFESSIONS.map((code) => ({ code, name: t(`profile.professions.${code}`) }))
    .filter((p) => plain(p.name).includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <Input
        testID="profession-search"
        label={term('profile.searchWork')}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
        returnKeyType="search"
      />
      {shown.length === 0 ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          <ShownText value={term('profile.noWorkMatch')} />
        </Text>
      ) : (
        <View
          className="flex-row flex-wrap gap-2"
          accessibilityRole={single ? 'radiogroup' : undefined}
          accessibilityLabel={single ? shownLabel(title) : undefined}
        >
          {shown.map(({ code }) => {
            const on = selected.includes(code);
            return (
              <Chip
                key={code}
                testID={`profession-${code}`}
                role={single ? 'radio' : undefined}
                label={term(`profile.professions.${code}`)}
                selected={on}
                disabled={full && !on}
                onPress={() => onPress(code)}
              />
            );
          })}
        </View>
      )}
    </>
  );
}

export function ProfessionSheet({
  open,
  onClose,
  title,
  description,
  fullNote,
  closeLabel,
  ...choices
}: ProfessionSheetProps) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={title}
      description={choices.full && fullNote ? fullNote : description}
      scrolls
    >
      <Button testID="profession-close" variant="secondary" label={closeLabel} onPress={onClose} />
      <Choices {...choices} title={title} />
    </Sheet>
  );
}
