// Deleting one's own account (K96, US-61). The screen says what happens and
// when before anything is asked of the server; the destructive button asks for
// the deletion, then signs out on every phone. Back at sign-in, the person can
// sign in again within the grace period and cancel (DeletionPending).
import type { Client, Result } from '@kv/kernel';
import { errorText, term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Card, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { DELETION_GRACE_DAYS, requestDeletion } from '../deletion';

export type DeleteAccountProps = {
  client: Client | null;
  /** Ends the session on every phone (the app lets go of this phone's push token first). */
  onSignOut: () => Promise<Result<null>>;
  /** The deletion is pending but this phone is still signed in: the gate shows it. */
  onPending: () => void;
  /** Goes back without deleting. */
  onKeep: () => void;
};

export function DeleteAccount({ client, onSignOut, onPending, onKeep }: DeleteAccountProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once, so a second tap before the re-render can't ask twice.
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const confirm = async () => {
    if (!client || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const res = await requestDeletion(client);
    if (!res.ok) {
      inFlight.current = false;
      if (!live.current) return;
      setBusy(false);
      setError(res.code);
      return;
    }
    // Signed out: the gate takes the app back to sign-in. If this phone could
    // not sign out, the gate shows the pending deletion instead.
    const out = await onSignOut();
    if (!out.ok) onPending();
  };

  return (
    <View className="gap-4">
      <Card>
        <Text variant="title">
          <Term k="screens.deleteAccount.intro" />
        </Text>
        <Text>
          <Term k="screens.deleteAccount.hidden" />
        </Text>
        <Text>
          <Term k="screens.deleteAccount.erased" params={{ days: DELETION_GRACE_DAYS }} />
        </Text>
        <Text>
          <Term k="screens.deleteAccount.cancel" />
        </Text>
        <Text>
          <Term k="screens.deleteAccount.signedOut" />
        </Text>
      </Card>
      <Button
        testID="delete-account-confirm"
        variant="destructive"
        label={term('screens.deleteAccount.confirm')}
        disabled={busy || !client}
        onPress={() => void confirm()}
      />
      <Button
        variant="secondary"
        label={term('screens.deleteAccount.keep')}
        disabled={busy}
        onPress={onKeep}
      />
      {error ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {errorText(error)}
        </Text>
      ) : null}
    </View>
  );
}
