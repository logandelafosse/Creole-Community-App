import type { Client } from '@kv/kernel';
import { requestEmailCode, resendWaitSeconds, verifyEmailCode } from '@kv/identity';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

type Sent = { email: string; sentAt: number };

type Props = {
  client: Client;
  onSignedIn: () => void;
  /** Back to the list of sign-in methods. */
  onBack: () => void;
};

/** Two steps: an email address, then the code that was sent to it. */
export function EmailCode({ client, onSignedIn, onBack }: Props) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<Sent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Ticks the resend countdown once a second while a code is out.
  useEffect(() => {
    if (!sent) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sent]);

  const wait = sent ? resendWaitSeconds(sent.sentAt, now) : 0;

  async function send(address: string) {
    setBusy(true);
    setError(null);
    const res = await requestEmailCode(client, address);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setCode('');
    setNow(res.value.sentAt);
    setSent(res.value);
  }

  async function verify() {
    if (!sent) return;
    setBusy(true);
    setError(null);
    const res = await verifyEmailCode(client, sent.email, code, sent.sentAt);
    setBusy(false);
    if (res.ok) onSignedIn();
    else setError(res.code);
  }

  function changeEmail() {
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
