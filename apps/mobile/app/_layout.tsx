import '../global.css';

import { ErrorState, PortalHost } from '@kv/ui/native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function RootLayout() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}

// Any render error below the root shows this screen instead of a blank page.
// English copy until the localization catalogs land.
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <SafeAreaView className="flex-1 justify-center bg-background dark:bg-background-dark">
      <ErrorState
        title="Something went wrong"
        body="This screen could not be shown."
        retryLabel="Try again"
        onRetry={() => void retry()}
      />
    </SafeAreaView>
  );
}
