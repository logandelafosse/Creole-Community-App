// Push on the phone (K71): stores the Expo push token once the member allows
// push (the app asks in context, not on launch), removes it at sign-out, and
// opens the right screen when a push is tapped.
// Web has no push in v1 (push.web.ts); it shows the in-app list only.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { inExpoGo } from '@kv/kernel/native';
import { t } from '@kv/localization';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { pushRoute, registerPushToken, removePushToken, type PushPlatform } from '../index';

/**
 * registered: the token is stored; not_asked: no permission yet and this call
 * may not ask; denied: the member said no (or was asked before);
 * unsupported: no push here.
 */
export type RegisterOutcome = 'registered' | 'not_asked' | 'denied' | 'unsupported';

/** Remembers on this phone that the member was asked, so the prompt comes once. */
export interface PromptMemory {
  asked(): Promise<boolean>;
  remember(): Promise<void>;
}

/** How long sign-out waits to remove the token before it goes on without. */
export const UNREGISTER_TIMEOUT_MS = 5_000;

/** The token this device stored in this run of the app, removed at sign-out. */
let registered: string | null = null;

/** The path of the screen that shows now, kept by the app (setShownPath). */
let shownPath: string | null = null;

/** Tells push which screen shows, so that a message in the open chat makes no banner. */
export function setShownPath(path: string | null): void {
  shownPath = path;
}

/** Whether a push is about a message in the chat that shows now: it is on the screen already. */
function inOpenChat(data: unknown): boolean {
  const path = pushRoute(data);
  return path !== null && path.startsWith('/conversation/') && path === shownPath;
}

const isPhone = (os: string): os is PushPlatform => os === 'ios' || os === 'android';

/** Push needs a phone build of this app: Expo Go has no remote push on Android, and its tokens are Expo Go's. */
const canPush = (os: string): os is PushPlatform => isPhone(os) && !inExpoGo();

/**
 * Stores this device's Expo push token when the member allows push.
 * Without `ask` it never shows the prompt: on launch it only refreshes a token
 * the member already allowed. With `ask` it may show the prompt, once ever on
 * this phone (`ask` remembers it), and never after a no. `projectId` is the
 * EAS project; without it no token can be made. In Expo Go it does nothing.
 */
export async function registerDevice(
  client: Client | null,
  projectId: string | undefined,
  ask?: PromptMemory,
): Promise<Result<RegisterOutcome>> {
  const platform = Platform.OS;
  if (!client || !projectId || !canPush(platform)) return ok('unsupported');
  try {
    // A push that arrives while the app is open still shows, except in its own chat.
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const show = !inOpenChat(notification.request.content.data);
        return {
          shouldShowBanner: show,
          shouldShowList: show,
          shouldPlaySound: false,
          shouldSetBadge: false,
        };
      },
    });
    // Android 13 shows the permission prompt only once a channel exists.
    if (platform === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: t('push.channel'),
        importance: AndroidImportance.HIGH,
      });
    }
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) {
      if (!permission.canAskAgain) return ok('denied');
      if (!ask) return ok('not_asked');
      if (await ask.asked()) return ok('denied');
      await ask.remember();
      permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) return ok('denied');
    }
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    const saved = await registerPushToken(client, token, platform);
    if (!saved.ok) return saved;
    registered = token;
    return ok('registered');
  } catch {
    // A simulator, no network to Expo, or no push credentials in this build.
    return err('push_unavailable');
  }
}

async function removeToken(client: Client, projectId: string | undefined): Promise<Result<null>> {
  let token = registered;
  // Not registered in this run (say, the app was started offline): ask Expo
  // for this device's token, which needs permission and the EAS project.
  if (!token && projectId && canPush(Platform.OS)) {
    const permission = await Notifications.getPermissionsAsync();
    if (permission.granted) {
      token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    }
  }
  if (!token) return ok(null);
  const res = await removePushToken(client, token);
  if (res.ok) registered = null;
  return res;
}

/**
 * Removes this device's token for the member; call before ending the session.
 * Gives up after UNREGISTER_TIMEOUT_MS, so sign-out never hangs offline.
 */
export async function unregisterDevice(
  client: Client | null,
  projectId?: string,
): Promise<Result<null>> {
  if (!client) return ok(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Result<null>>((resolve) => {
    timer = setTimeout(() => resolve(err('timeout')), UNREGISTER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      removeToken(client, projectId).catch(() => err<null>('push_unavailable')),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Calls `open` with the path of a tapped push: the one that started the app, then each later tap. */
export function usePushTaps(open: (path: string) => void): void {
  useEffect(() => {
    const handle = (response: Notifications.NotificationResponse | null | undefined) => {
      const data = response?.notification?.request?.content?.data;
      if (!data) return;
      Notifications.clearLastNotificationResponse();
      const path = pushRoute(data);
      if (path) open(path);
    };
    handle(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(handle);
    return () => subscription.remove();
  }, [open]);
}
