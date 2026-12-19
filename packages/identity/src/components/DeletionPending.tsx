// The gate screen of an account whose deletion is pending (K96, US-61). It
// shows when the server will erase the account and offers two ways out:
// cancel the deletion (the account comes back as it was), or sign out.
import type { Client, Result } from '@kv/kernel';
import { errorText, formatDate, term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Card, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { cancelDeletion } from '../deletion';
import { getGate, type AccessState } from '../gate';
import { SignOutButton } from './SignOutButton';

export type DeletionPendingProps = {
  client: Client;
  /** The deletion was cancelled; the gate decides the next screen from this state. */
  onCancelled: (state: AccessState) => void;
  /** Ends the session on this phone. */
  onSignOut: () => Promise<Result<null>>;
};

export function DeletionPending({ client, onCancelled, onSignOut }: DeletionPendingProps) {
  // undefined while reading; null when the server gave no date.
  const [purgeAt, setPurgeAt] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    void getGate(client).then((res) => {
      if (live.current) setPurgeAt(res.ok ? (res.value.purgeAt ?? null) : null);
    });
    return () => {
      live.current = false;
    };
  }, [client]);

  const cancel = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const res = await cancelDeletion(client);
    inFlight.current = false;
    if (res.ok) return onCancelled(res.value);
    if (!live.current) return;
    setBusy(false);
    setError(res.code);
  };

  return (
    <View className="gap-4">
      <Card>
        <Text>
          <Term k="screens.gate.deletion.hidden" />
        </Text>
        {purgeAt === undefined ? null : (
          <Text>
            {purgeAt ? (
              <Term
                k="screens.gate.deletion.erasedOn"
                params={{ date: formatDate(new Date(purgeAt)) }}
              />
            ) : (
              <Term k="screens.gate.deletion.erasedLater" />
            )}
          </Text>
        )}
        <Text>
          <Term k="screens.gate.deletion.cancelNote" />
        </Text>
      </Card>
      <Button
        testID="deletion-cancel"
        label={term('screens.gate.deletion.cancel')}
        disabled={busy}
        onPress={() => void cancel()}
      />
      {error ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {errorText(error)}
        </Text>
      ) : null}
      {/* No sign-out while a cancel is on its way: its answer must reach this screen. */}
      <SignOutButton onSignOut={onSignOut} disabled={busy} />
    </View>
  );
}
