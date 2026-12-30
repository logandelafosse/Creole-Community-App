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
import { hide as hideSplash, preventAutoHideAsync } from 'expo-splash-screen';
import { useEffect, useMemo } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { startAppearance } from '@/appearance';
import { SystemBars } from '@/components/SystemBars';
import { DevVersion } from '@/dev/DevVersion';
import { useAppFonts } from '@/fonts';
import { appGate } from '@/gate/appGate';
import { startReporting } from '@/reporting';
import { ScreenTimer } from '@/ScreenTimer';
import { useAppearanceReady } from '@/useAppearanceReady';

startReporting();
startAppearance();
appGate.start();
// The splash stays until the first screen can show in its own fonts and colours.
void preventAutoHideAsync().catch(() => undefined);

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
  // Under the splash until both are ready, rather than text or colours that jump.
  const fontsReady = useAppFonts();
  const appearanceReady = useAppearanceReady();
  const ready = fontsReady && appearanceReady;
  useEffect(() => {
    if (ready) hideSplash();
  }, [ready]);
  if (!ready) return null;
  return (
    <ThemeProvider value={theme}>
      <SystemBars />
      <ScreenTimer />
      <Stack screenOptions={{ headerShown: false }} />
      <DevVersion />
      <PortalHost />
    </ThemeProvider>
  );
}

// Any render error below the root shows this screen instead of a blank page.
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // The route pattern (such as "post/[id]"), never the filled-in URL.
  const route = '/' + useSegments().join('/');
  useEffect(() => {
    // An error on the way to the first screen: the splash must not cover this one.
    hideSplash();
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
