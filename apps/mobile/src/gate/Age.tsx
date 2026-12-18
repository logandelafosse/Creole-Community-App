import type { Client } from '@kv/kernel';
import {
  parseBirthMonth,
  submitAgeCheck,
  type AccessState,
  type AgeSignalReader,
} from '@kv/identity';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Input, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';
import { signOutOfApp } from '@/signOut';

const QUESTION = term('screens.gate.age.question');
const NOTE = term('screens.gate.age.note');

type Props = {
  client: Client | null;
  readSignal: AgeSignalReader;
  /** The account moved on; the gate decides the next screen. */
  onDone: (state: AccessState) => void;
  /** The account is closed and signed out; show the closing screen. */
  onIneligible: () => void;
};

/**
 * A neutral question: birth month and year, with no hint of the age needed.
 * The server decides, using the store's age signal as well.
 */
export function Age({ client, readSignal, onDone, onIneligible }: Props) {
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!client) return;
    const birth = parseBirthMonth(year, month);
    if (!birth) return setError('invalid_birth_date');
    setBusy(true);
    setError(null);
    const signal = await readSignal();
    const res = await submitAgeCheck(client, birth, signal);
    if (!res.ok) {
      setBusy(false);
      return setError(res.code);
    }
    if (res.value === 'age_ineligible') {
      await signOutOfApp(client);
      onIneligible();
    } else {
      onDone(res.value);
    }
  }

  return (
    <Placeholder title={term('screens.gate.age.title')}>
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : (
        <View className="gap-3">
          <Text accessibilityLabel={shownLabel(QUESTION)}>
            <ShownText value={QUESTION} />
          </Text>
          <Input
            testID="age-month"
            label={term('screens.gate.age.month')}
            value={month}
            onChangeText={setMonth}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={2}
          />
          <Input
            testID="age-year"
            label={term('screens.gate.age.year')}
            value={year}
            onChangeText={setYear}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={4}
            onSubmitEditing={() => void submit()}
          />
          <Text tone="muted" variant="caption" accessibilityLabel={shownLabel(NOTE)}>
            <ShownText value={NOTE} />
          </Text>
          <Button
            label={term('screens.gate.age.continue')}
            disabled={busy}
            onPress={() => void submit()}
          />
          {error ? (
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(error)}
            </Text>
          ) : null}
        </View>
      )}
    </Placeholder>
  );
}
