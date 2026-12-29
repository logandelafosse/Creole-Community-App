import { term } from '@kv/localization';
import { ShownText, Term } from '@kv/localization/native';
import { Button, Chip, Text } from '@kv/ui/native';
import { useState } from 'react';
import { Keyboard, View } from 'react-native';

import { ProfessionSheet } from './ProfessionSheet';

import type { Profession } from '../professions';
import { PROFILE_LIMITS } from '../profile';

type Props = {
  value: Profession[];
  onChange: (next: Profession[]) => void;
  disabled?: boolean;
};

/** What a member does for work: the ones chosen, and a button that opens the list. */
export function ProfessionField({ value, onChange, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const max = PROFILE_LIMITS.professions;
  const toggle = (code: Profession) => {
    if (value.includes(code)) onChange(value.filter((p) => p !== code));
    else if (value.length < max) onChange([...value, code]);
  };
  return (
    <View className="gap-2">
      <Text variant="label">
        <Term k="profile.work" />
      </Text>
      <Text variant="caption" tone="muted">
        <ShownText value={term('profile.workHint', { max })} />
      </Text>
      {value.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {value.map((code) => (
            <Chip
              key={code}
              testID={`profile-profession-${code}`}
              label={term(`profile.professions.${code}`)}
              selected
              onPress={() => toggle(code)}
            />
          ))}
        </View>
      ) : null}
      <Button
        testID="profile-add-profession"
        variant="secondary"
        label={term('profile.addWork')}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
      />
      <ProfessionSheet
        open={open}
        onClose={() => setOpen(false)}
        title={term('profile.work')}
        selected={value}
        onPress={toggle}
        full={value.length >= max}
        fullNote={term('profile.workFull', { max })}
        closeLabel={term('profile.workDone')}
      />
    </View>
  );
}
