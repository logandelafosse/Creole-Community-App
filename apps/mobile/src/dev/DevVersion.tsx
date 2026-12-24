import { term, type Shown } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Text, Toast } from '@kv/ui/native';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTabBarHeight } from '@/navigation/TabsFromConfig';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

import { watchSignIns } from './signIns';
import { isDevVersion } from './version';

const SIGNED_IN: Shown = term('app.dev.signedIn');

/** Marks the dev version, over every screen. Nothing in the version members use. */
export function DevVersion() {
  return isDevVersion() ? <DevMarks /> : null;
}

/**
 * A gold line under the status bar with "Dev version" hanging from it, and a
 * toast after each sign-in. Both lie over the screens and let taps through, so
 * a screen on dev is laid out as it is for members.
 */
function DevMarks() {
  const insets = useSafeAreaInsets();
  const tabBar = useTabBarHeight();
  const [message, setMessage] = useState<Shown | null>(null);
  const done = useCallback(() => setMessage(null), []);

  useEffect(() => {
    const client = getClient();
    if (!client) return;
    return watchSignIns(client, deviceStorage(), () => setMessage(SIGNED_IN));
  }, []);

  return (
    <>
      <View
        testID="dev-version"
        className="absolute inset-x-0 items-center"
        pointerEvents="none"
        style={{ top: insets.top }}
      >
        <View className="h-[3px] w-full bg-accent dark:bg-accent-dark" />
        <View className="rounded-b-xl bg-accent px-3 dark:bg-accent-dark">
          <Text
            variant="caption"
            tone="inherit"
            className="text-accent-foreground dark:text-accent-foreground-dark"
          >
            <Term k="app.dev.label" />
          </Text>
        </View>
      </View>
      <Toast message={message} onDone={done} bottom={tabBar + 12} />
    </>
  );
}
