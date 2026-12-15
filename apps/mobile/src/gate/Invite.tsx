import type { Client } from '@kv/kernel';
import { redeemInvite, type AccessState } from '@kv/identity';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Input, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';

const INTRO = term('screens.gate.invite.intro');

type Props = {
  client: Client | null;
  /** The code worked; the gate decides the next screen. */
  onDone: (state: AccessState) => void;
};

export function Invite({ client, onDone }: Props) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!client) return;
    setBusy(true);
    setError(null);
    const res = await redeemInvite(client, code);
    setBusy(false);
    if (res.ok) onDone(res.value);
    else setError(res.code);
  }

  return (
    <Placeholder title={term('screens.gate.invite.title')}>
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : (
        <View className="gap-3">
          <Text accessibilityLabel={shownLabel(INTRO)}>
            <ShownText value={INTRO} />
          </Text>
          <Input
            testID="invite-code"
            label={term('screens.gate.invite.codeLabel')}
            value={code}
            onChangeText={setCode}
            error={error ? errorText(error) : undefined}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            onSubmitEditing={() => void submit()}
          />
          <Button
            label={term('screens.gate.invite.continue')}
            disabled={busy}
            onPress={() => void submit()}
          />
        </View>
      )}
    </Placeholder>
  );
}
