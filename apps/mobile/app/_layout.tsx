import '../global.css';

import { report } from '@kv/kernel';
import { term } from '@kv/localization';
import { color } from '@kv/ui';
import { ErrorState, PortalHost, useColorScheme } from '@kv/ui/native';
import {
  DefaultTheme,
  Stack,
  ThemeProvider,
  useSegments,
  type ErrorBoundaryProps,
} from 'expo-router';
import { useEffect, useMemo } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { SystemBars } from '@/components/SystemBars';
import { useAppFonts } from '@/fonts';
import { appGate } from '@/gate/appGate';
import { startReporting } from '@/reporting';

startReporting();
appGate.start();

export default function RootLayout() {
  const scheme = useColorScheme();
  // The ground behind every screen. Without it the router paints its own light
  // grey, which shows in dark mode beside the tab bar's rounded corners.
  const theme = useMemo(
    () => ({
      ...DefaultTheme,
      dark: scheme === 'dark',
      colors: { ...DefaultTheme.colors, background: color('background', scheme) },
    }),
    [scheme],
  );
  // A blank frame for the moment the fonts load, rather than text that jumps.
  if (!useAppFonts()) return null;
  return (
    <ThemeProvider value={theme}>
      <SystemBars />
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </ThemeProvider>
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
      <SystemBars />
      <ErrorState
        title={term('app.error.title')}
        body={term('app.error.body')}
        retryLabel={term('app.error.retry')}
        onRetry={() => void retry()}
      />
    </SafeAreaView>
  );
}
