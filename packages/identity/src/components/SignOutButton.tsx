// Sign out on this phone (K94), after asking once. The app passes the sign-out
// itself, so it can let go of this phone's push token first; when it succeeds
// the session ends and the gate takes the app back to sign-in.
import type { Result } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

export type SignOutButtonProps = {
  /** Ends the session on this phone. */
  onSignOut: () => Promise<Result<null>>;
  /** Turns the button off, for example while the screen runs another action. */
  disabled?: boolean;
};

export function SignOutButton({ onSignOut, disabled = false }: SignOutButtonProps) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once, so a second tap before the re-render can't sign out twice.
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const signOut = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const res = await onSignOut();
    inFlight.current = false;
    // Signed out: the gate moves on and this screen goes.
    if (res.ok || !live.current) return;
    setBusy(false);
    setError(res.code);
  };

  if (!asking) {
    return (
      <Button
        testID="sign-out"
        variant="secondary"
        label={term('screens.settings.signOut')}
        disabled={disabled}
        onPress={() => setAsking(true)}
      />
    );
  }
  return (
    <View className="gap-2">
      <Text accessibilityLiveRegion="polite">{t('screens.settings.signOutConfirm')}</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          testID="sign-out-confirm"
          variant="destructive"
          label={term('screens.settings.signOutYes')}
          disabled={busy || disabled}
          onPress={() => void signOut()}
        />
        <Button
          variant="secondary"
          label={term('screens.settings.signOutNo')}
          disabled={busy}
          onPress={() => {
            setError(null);
            setAsking(false);
          }}
        />
      </View>
      {error ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {errorText(error)}
        </Text>
      ) : null}
    </View>
  );
}
