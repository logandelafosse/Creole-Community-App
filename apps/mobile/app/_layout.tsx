import '../global.css';

import { report } from '@kv/kernel';
import { t } from '@kv/localization';
import { ErrorState, PortalHost } from '@kv/ui/native';
import { Stack, useSegments, type ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { startReporting } from '@/reporting';

startReporting();

export default function RootLayout() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}

// Any render error below the root shows this screen instead of a blank page.
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // The route pattern (such as "post/[id]"), never the filled-in URL.
  const route = '/' + useSegments().join('/');
  useEffect(() => {
    report(error, { route, module: 'app', code: 'render_error' });
  }, [error, route]);

  return (
    <SafeAreaView className="flex-1 justify-center bg-background dark:bg-background-dark">
      <ErrorState
        title={t('app.error.title')}
        body={t('app.error.body')}
        retryLabel={t('app.error.retry')}
        onRetry={() => void retry()}
      />
    </SafeAreaView>
  );
}
