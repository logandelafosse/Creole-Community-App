import { useRequestGate, type Client, type Result } from '@kv/kernel';
import {
  parseBirthYear,
  submitAgeCheck,
  type AccessState,
  type AgeSignalReader,
} from '@kv/identity';
import {
  errorText,
  monthNames,
  readMonth,
  shownLabel,
  t,
  term,
  useUiLanguage,
} from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { announce, Button, Input, PickInput, Text } from '@kv/ui/native';
import { useRef, useState, type ComponentRef } from 'react';
import { Keyboard, View, type TextInput } from 'react-native';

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
 * The month is picked from a list or typed, as a name or a number.
 * The server decides, using the store's age signal as well.
 */
export function Age({ client, readSignal, onDone, onIneligible }: Props) {
  const names = monthNames(useUiLanguage());
  const [month, setMonth] = useState<number | null>(null);
  // What is being typed, until the field is left and it reads as a month.
  const [typed, setTyped] = useState<string | null>(null);
  const [year, setYear] = useState('');
  const [missing, setMissing] = useState({ month: false, year: false });
  const monthField = useRef<ComponentRef<typeof TextInput>>(null);
  const yearField = useRef<ComponentRef<typeof TextInput>>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requests = useRequestGate();

  const chosen = typed === null ? month : readMonth(typed);

  function chooseMonth(next: number) {
    setMonth(next);
    setTyped(null);
    setMissing((m) => ({ ...m, month: false }));
  }

  async function submit() {
    if (!client || busy) return;
    const birthYear = parseBirthYear(year);
    if (chosen === null || birthYear === null) {
      setError(null);
      setMissing({ month: chosen === null, year: birthYear === null });
      // Focus goes to the first field with a problem, where its alert is read.
      (chosen === null ? monthField : yearField).current?.focus();
      // A field that already has focus isn't read again, so iOS is told as well.
      announce(t(chosen === null ? 'screens.gate.age.monthError' : 'screens.gate.age.yearError'));
      return;
    }
    const birth = { year: birthYear, month: chosen };
    setBusy(true);
    setError(null);
    // The keyboard would cover a refusal, which shows under the button.
    Keyboard.dismiss();
    // Signed out meanwhile, the screen is gone: neither the signal nor the
    // answer is for the next account.
    await requests.latest('signal', readSignal, (signal) => {
      void requests.latest(
        'check',
        () => submitAgeCheck(client, birth, signal),
        (res) => void answered(client, res),
      );
    });
  }

  async function answered(c: Client, res: Result<AccessState>) {
    if (!res.ok) {
      setBusy(false);
      return setError(res.code);
    }
    if (res.value === 'age_ineligible') {
      await signOutOfApp(c);
      onIneligible();
    } else {
      onDone(res.value);
    }
  }

  return (
    <Placeholder title={term('screens.gate.age.title')} keyboardShouldPersistTaps="handled">
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : (
        <View className="gap-3">
          <Text accessibilityLabel={shownLabel(QUESTION)}>
            <ShownText value={QUESTION} />
          </Text>
          <PickInput
            ref={monthField}
            testID="age-month"
            label={term('screens.gate.age.month')}
            placeholder={t('screens.gate.age.monthHint')}
            value={typed ?? (month === null ? '' : names[month - 1])}
            onChangeText={(text) => {
              setTyped(text);
              setMissing((m) => ({ ...m, month: false }));
            }}
            onBlur={() => {
              if (typed !== null && chosen !== null) chooseMonth(chosen);
            }}
            error={missing.month ? term('screens.gate.age.monthError') : undefined}
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => yearField.current?.focus()}
            options={names}
            selected={chosen === null ? null : chosen - 1}
            onPick={(index) => chooseMonth(index + 1)}
            listTitle={term('screens.gate.age.monthList')}
            cancelLabel={term('screens.gate.age.monthCancel')}
          />
          <Input
            ref={yearField}
            testID="age-year"
            label={term('screens.gate.age.year')}
            value={year}
            onChangeText={(text) => {
              setYear(text);
              setMissing((m) => ({ ...m, year: false }));
            }}
            error={missing.year ? term('screens.gate.age.yearError') : undefined}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={4}
            // submit() decides where focus goes; the web reads only blurOnSubmit.
            submitBehavior="submit"
            blurOnSubmit={false}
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
