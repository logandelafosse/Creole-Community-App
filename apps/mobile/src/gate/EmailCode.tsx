import type { Client } from '@kv/kernel';
import { requestEmailCode, resendWaitSeconds, verifyEmailCode } from '@kv/identity';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { SentCode, SentCodeStore } from './sentCode';

type Props = {
  client: Client;
  /** A code sent before the screen opened: it opens on the code step. */
  initial: SentCode | null;
  /** Keeps what was sent, for when the app closes before the code is typed. */
  store: SentCodeStore;
  onSignedIn: () => void;
  /** Back to the list of sign-in methods. */
  onBack: () => void;
};

/** Two steps: an email address, then the code that was sent to it. */
export function EmailCode({ client, initial, store, onSignedIn, onBack }: Props) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<SentCode | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Set before each call: the keyboard's Enter works while the button is
  // disabled, and a second press would ask for a second code.
  const calling = useRef(false);

  // Ticks the resend countdown once a second while a code is out.
  useEffect(() => {
    if (!sent) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sent]);

  const wait = sent ? resendWaitSeconds(sent.sentAt, now) : 0;

  async function send(address: string) {
    if (calling.current) return;
    calling.current = true;
    setBusy(true);
    setError(null);
    const epoch = store.epoch();
    const res = await requestEmailCode(client, address);
    calling.current = false;
    setBusy(false);
    if (!res.ok) return setError(res.code);
    // Kept even when this screen has closed meanwhile: the code is out.
    void store.save(res.value, epoch);
    setCode('');
    setNow(res.value.sentAt);
    setSent(res.value);
  }

  async function verify() {
    if (!sent || calling.current) return;
    calling.current = true;
    setBusy(true);
    setError(null);
    const res = await verifyEmailCode(client, sent.email, code, sent.sentAt);
    calling.current = false;
    setBusy(false);
    if (res.ok) onSignedIn();
    else setError(res.code);
  }

  function changeEmail() {
    void store.forget();
    setSent(null);
    setCode('');
    setError(null);
  }

  if (!sent) {
    return (
      <View className="gap-3">
        <Input
          testID="email-address"
          label={term('screens.gate.emailCode.emailLabel')}
          value={email}
          onChangeText={setEmail}
          error={error ? errorText(error) : undefined}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          inputMode="email"
          onSubmitEditing={() => void send(email)}
        />
        <Button
          label={term('screens.gate.emailCode.send')}
          disabled={busy}
          onPress={() => void send(email)}
        />
        <Button
          label={term('screens.gate.emailCode.back')}
          variant="ghost"
          disabled={busy}
          onPress={onBack}
        />
      </View>
    );
  }

  const sentTo = term('screens.gate.emailCode.sentTo', { email: sent.email });
  const resendIn = term('screens.gate.emailCode.resendIn', { seconds: wait });
  return (
    <View className="gap-3">
      <Text tone="muted" accessibilityLabel={shownLabel(sentTo)}>
        <ShownText value={sentTo} />
      </Text>
      <Input
        testID="email-code"
        label={term('screens.gate.emailCode.codeLabel')}
        value={code}
        onChangeText={setCode}
        error={error ? errorText(error) : undefined}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        inputMode="numeric"
        onSubmitEditing={() => void verify()}
      />
      <Button
        label={term('screens.gate.emailCode.verify')}
        disabled={busy}
        onPress={() => void verify()}
      />
      <Button
        label={term('screens.gate.emailCode.resend')}
        variant="secondary"
        disabled={busy || wait > 0}
        onPress={() => void send(sent.email)}
      />
      {wait > 0 ? (
        <Text tone="muted" variant="caption" accessibilityLabel={shownLabel(resendIn)}>
          <ShownText value={resendIn} />
        </Text>
      ) : null}
      <Button
        label={term('screens.gate.emailCode.changeEmail')}
        variant="ghost"
        disabled={busy}
        onPress={changeEmail}
      />
    </View>
  );
}
