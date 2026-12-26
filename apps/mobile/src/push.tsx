// Push on this phone (K71). On launch the app only refreshes the token of a
// member who already allowed push; it never shows the prompt there. It asks
// in context instead: the first time the member opens the Messages tab or the
// Notifications screen (K72), where a push is easiest to understand. The
// prompt shows once ever on this phone: after a no, it never asks again. A
// tapped push opens the screen it names. A message in the chat that shows now
// makes no banner.
import {
  registerDevice,
  setShownPath,
  usePushTaps,
  type PromptMemory,
} from '@kv/notifications/native';
import Constants from 'expo-constants';
import { router, usePathname, type Href } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';

import { getClient } from './session';

/** The EAS project id (app.config.ts); push needs it. */
export function easProjectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const id = extra?.eas?.projectId;
  return typeof id === 'string' && id ? id : undefined;
}

const ASKED_KEY = 'kv.push.asked';

/** Whether this phone showed the push prompt; kept in the secure store. */
export const pushPrompt: PromptMemory = {
  asked: async () => (await SecureStore.getItemAsync(ASKED_KEY).catch(() => null)) === '1',
  remember: () => SecureStore.setItemAsync(ASKED_KEY, '1').catch(() => undefined),
};

const openPath = (path: string) => router.push(path as Href);

/** Renders nothing. `member`: the account is past the gate. */
export function PushSetup({ member }: { member: boolean }) {
  usePushTaps(openPath);
  const path = usePathname();
  useEffect(() => {
    setShownPath(path);
    return () => setShownPath(null);
  }, [path]);
  useEffect(() => {
    if (member) void registerDevice(getClient(), easProjectId());
  }, [member]);
  return null;
}

/** On Messages and Notifications: asks for push the first time (once ever on this phone). */
export function useAskForPush() {
  useEffect(() => {
    void registerDevice(getClient(), easProjectId(), pushPrompt);
  }, []);
}
