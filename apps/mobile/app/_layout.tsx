import '../global.css';

import { report } from '@kv/kernel';
import { term } from '@kv/localization';
import { ErrorState, PortalHost } from '@kv/ui/native';
import { Stack, useSegments, type ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DevVersion } from '@/dev/DevVersion';
import { useAppFonts } from '@/fonts';
import { appGate } from '@/gate/appGate';
import { startReporting } from '@/reporting';

startReporting();
appGate.start();

export default function RootLayout() {
  // A blank frame for the moment the fonts load, rather than text that jumps.
  if (!useAppFonts()) return null;
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <DevVersion />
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
        title={term('app.error.title')}
        body={term('app.error.body')}
        retryLabel={term('app.error.retry')}
        onRetry={() => void retry()}
      />
    </SafeAreaView>
  );
}
