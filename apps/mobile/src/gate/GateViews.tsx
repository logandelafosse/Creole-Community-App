import { errorText, t, term } from '@kv/localization';
import { ErrorState } from '@kv/ui/native';
import { ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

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
    </SafeAreaView>
  );
}
