// Kernel: React Native entry (module-owned components).
import { isRunningInExpoGo, requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import * as ExpoLinking from 'expo-linking';
import { useState } from 'react';
import { Linking, Platform, Share } from 'react-native';

import { shareOnWeb, webLink, type ShareOutcome } from './links';
import { err, ok, type Result } from './result';
import { SendKey } from './sendKey';

/** One form's send key, kept while the form is on the screen. */
export function useSendKey(): SendKey {
  return useState(() => new SendKey(randomUUID))[0];
}

/**
 * Opens the phone's share sheet with a link. On the web: the browser's share
 * sheet where it has one, else the link is copied (`copied`, so the screen
 * can say so). `share_failed` when neither works.
 */
export async function shareUrl(url: string): Promise<Result<ShareOutcome>> {
  try {
    if (Platform.OS === 'web') return ok(await shareOnWeb(url));
    // iOS shares a url as a link; Android shares text only.
    const res = await Share.share(Platform.OS === 'ios' ? { url } : { message: url });
    return ok(res.action === Share.dismissedAction ? 'dismissed' : 'shared');
  } catch {
    return err('share_failed');
  }
}

/**
 * Whether the app runs inside the Expo Go app (not a development or store
 * build). Expo Go has no push on Android, its own bundle ID and URL scheme,
 * and no calendar module, so those features step aside there
 * (docs/setup/local.md, "Run it in Expo Go").
 */
export function inExpoGo(): boolean {
  return Platform.OS !== 'web' && isRunningInExpoGo();
}

/**
 * Whether this build carries the native module `name` (the name the package
 * passes to requireNativeModule, such as 'ExpoAgeRange'). Ask before
 * requiring a package that some builds lack. A try/catch around the require
 * is not enough: when it runs from a press or an effect, Metro reports the
 * error as fatal before the catch sees it (a red screen in development, a
 * crash in a release build).
 */
export function hasNativeModule(name: string): boolean {
  return requireOptionalNativeModule(name) !== null;
}

/**
 * A link back into the app for `path` while it runs in Expo Go: the dev
 * server's exp:// address (exp://192.168.1.5:8081/--/auth/callback), since
 * Expo Go can't open the app's own scheme.
 */
export function expoGoLink(path: string): string {
  return ExpoLinking.createURL(path);
}

type WebWindow = { open?: (url: string, target: string, features: string) => unknown };

/**
 * Opens a web link outside the app: in the phone's default browser
 * (Linking.openURL), never a browser view inside the app. On the web: a new
 * tab with no link back to the app. It opens the site `webLink` names, whatever
 * the link's spelling. `invalid` for anything but an http(s) link;
 * `open_failed` when it can't be opened.
 */
export async function openExternal(url: string): Promise<Result<void>> {
  const link = /^https?:\/\/\S+$/i.test(url) ? webLink(url) : null;
  if (!link) return err('invalid');
  try {
    if (Platform.OS === 'web') {
      const web = (globalThis as { window?: WebWindow }).window;
      if (!web?.open) return err('open_failed');
      // With noopener the new tab is not returned, so null is not a failure.
      web.open(link.href, '_blank', 'noopener');
    } else {
      await Linking.openURL(link.href);
    }
    return ok(undefined);
  } catch {
    return err('open_failed');
  }
}
