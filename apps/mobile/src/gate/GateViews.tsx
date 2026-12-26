import { SignOutButton } from '@kv/identity/native';
import { errorText, t, term } from '@kv/localization';
import { ErrorState } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { gateFooter } from '@/feedback/entries';
import { getClient } from '@/session';
import { signOutOfApp } from '@/signOut';

import type { AppStep } from './controller';

/** The way out for an account that can't open Settings yet. */
function GateSignOut() {
  const client = getClient();
  return client ? <SignOutButton onSignOut={() => signOutOfApp(client)} /> : null;
}

/**
 * What the gate puts under a step's screen: Sign out, then the link to the
 * team. A visitor's steps have no session to end, and the deletion step has
 * its own Sign out, off while a cancel is on its way.
 */
export function stepFooter(step: AppStep): ReactNode {
  const link = gateFooter(step);
  if (step === '/language' || step === '/sign-in' || step === '/deletion') return link;
  return (
    <View className="gap-1">
      <GateSignOut />
      {link}
    </View>
  );
}

/** Shown while the gate reads the device and the account. */
export function GateWait() {
  return (
    <SafeAreaView className="flex-1 items-center justify-center bg-background dark:bg-background-dark">
      <ActivityIndicator accessibilityLabel={t('app.loading')} />
    </SafeAreaView>
  );
}

/** Shown when the account's gate could not be read. */
export function GateError({ code, onRetry }: { code: string; onRetry: () => void }) {
  return (
    <SafeAreaView className="flex-1 justify-center bg-background dark:bg-background-dark">
      <ErrorState
        title={term('app.error.title')}
        body={errorText(code)}
        retryLabel={term('app.error.retry')}
        onRetry={onRetry}
      />
      <View className="px-6">
        <GateSignOut />
      </View>
    </SafeAreaView>
  );
}
