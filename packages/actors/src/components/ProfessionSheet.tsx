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
  selected: readonly Profession[];
  onPress: (code: Profession) => void;
  /** One choice (radio) instead of several. */
  single?: boolean;
  /** Why no more can be chosen, once that is so. Those chosen can still be taken off. */
  full?: Shown;
};

/** Lower case, without accents, so what is typed matches however it's written. */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

export function ProfessionSheet(props: ProfessionSheetProps) {
  const { open, onClose, title, selected, onPress, single = false, full } = props;
  const [search, setSearch] = useState('');
  // The next opening starts with the whole list.
  const close = () => {
    setSearch('');
    onClose();
  };
  const shown = PROFESSIONS.map((code) => ({ code, name: t(`profile.professions.${code}`) }))
    .filter((p) => plain(p.name).includes(plain(search)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? undefined : close())}
      title={title}
      description={full}
      scrolls
      fixed={
        <Button
          testID="profession-close"
          variant="secondary"
          label={term('profile.workDone')}
          onPress={close}
        />
      }
    >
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
      ) : null}
      <View
        className="flex-row flex-wrap gap-2"
        accessibilityRole={single ? 'radiogroup' : undefined}
        accessibilityLabel={single ? shownLabel(title) : undefined}
      >
        {shown.map(({ code }) => (
          <Chip
            key={code}
            testID={`profession-${code}`}
            role={single ? 'radio' : 'checkbox'}
            label={term(`profile.professions.${code}`)}
            selected={selected.includes(code)}
            disabled={Boolean(full) && !selected.includes(code)}
            onPress={() => {
              onPress(code);
              if (single) close();
            }}
          />
        ))}
      </View>
    </Sheet>
  );
}
