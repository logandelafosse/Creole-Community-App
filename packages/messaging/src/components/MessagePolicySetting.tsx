import type { Client } from '@kv/kernel';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Card, Chip, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { getMessagePolicy, MESSAGE_POLICIES, setMessagePolicy, type MessagePolicy } from '../index';

const TITLE = term('messaging.policyTitle');

export type MessagePolicySettingProps = {
  /** Null in a build with no backend: the choices show but can't be used. */
  client: Client | null;
};

/**
 * Who can message me: everyone, people I follow, or nobody, as one-of-three
 * chips. A choice saves at once; if saving fails, the saved choice comes back
 * and the error shows.
 */
export function MessagePolicySetting({ client }: MessagePolicySettingProps) {
  const [policy, setPolicy] = useState<MessagePolicy | null>(null);
  const [busy, setBusy] = useState(client !== null);
  const [error, setError] = useState<string | null>(client ? null : errorText('unavailable'));
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    if (client) {
      void getMessagePolicy(client).then((res) => {
        if (!live.current) return;
        setBusy(false);
        if (res.ok) setPolicy(res.value);
        else setError(errorText(res.code));
      });
    }
    return () => {
      live.current = false;
    };
  }, [client]);

  const choose = async (next: MessagePolicy) => {
    if (!client || busy || next === policy) return;
    const was = policy;
    setPolicy(next);
    setBusy(true);
    setError(null);
    const res = await setMessagePolicy(client, next);
    if (!live.current) return;
    setBusy(false);
    if (!res.ok) {
      setPolicy(was);
      setError(errorText(res.code));
    }
  };

  return (
    <Card>
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(TITLE)}>
        <ShownText value={TITLE} />
      </Text>
      <Text tone="muted">
        <ShownText value={term('messaging.policyIntro')} />
      </Text>
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
        {MESSAGE_POLICIES.map((p) => (
          <Chip
            key={p}
            testID={`message-policy-${p}`}
            role="radio"
            label={term(`messaging.policies.${p}`)}
            selected={policy === p}
            disabled={!client || busy}
            onPress={() => void choose(p)}
          />
        ))}
      </View>
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </Card>
  );
}
