import type { Client } from '@kv/kernel';
import { getGate, type AccessState } from '@kv/identity';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';

const BODY = term('screens.gate.approval.body');
const WAITING = term('screens.gate.approval.waiting');

type Props = {
  client: Client | null;
  /** The account is no longer waiting; the gate decides the next screen. */
  onMoved: (state: AccessState) => void;
};

/** Shown while an account waits for an admin's approval (approval sign-up mode). */
export function Approval({ client, onMoved }: Props) {
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    if (!client) return;
    setBusy(true);
    setError(null);
    const res = await getGate(client);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    if (res.value.state === 'pending_approval') setChecked(true);
    else onMoved(res.value.state);
  }

  return (
    <Placeholder title={term('screens.gate.approval.title')}>
      <View className="gap-3">
        <Text accessibilityLabel={shownLabel(BODY)}>
          <ShownText value={BODY} />
        </Text>
        {client ? (
          <Button
            label={term('screens.gate.approval.check')}
            variant="secondary"
            disabled={busy}
            onPress={() => void check()}
          />
        ) : null}
        {checked ? (
          <Text tone="muted" accessibilityRole="alert" accessibilityLabel={shownLabel(WAITING)}>
            <ShownText value={WAITING} />
          </Text>
        ) : null}
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
      </View>
    </Placeholder>
  );
}
