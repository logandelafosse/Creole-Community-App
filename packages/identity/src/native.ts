// Identity: React Native entry (module-owned components and device sign-in).
import type { Client } from '@kv/kernel';
import { hasNativeModule, inExpoGo } from '@kv/kernel/native';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import {
  readRedirect,
  signalFromRange,
  type AgeSignalReader,
  type Provider,
  type ProviderAdapter,
  type ProviderResult,
} from './index';

/**
 * The real provider step. Apple on iOS uses the system sheet (an ID token
 * with a nonce, and Apple's authorization code); everything else opens the provider in a browser window and
 * comes back to `redirectTo` with a one-time code. On web the page itself
 * goes to the provider and the kernel client finishes the sign-in on return.
 * In Expo Go Apple uses the browser too: the sheet's token would name Expo
 * Go's bundle ID, which the backend doesn't accept.
 */
export function createProviderAdapter(client: Client, redirectTo: string): ProviderAdapter {
  return async (provider) => {
    if (
      provider === 'apple' &&
      Platform.OS === 'ios' &&
      !inExpoGo() &&
      (await AppleAuthentication.isAvailableAsync())
    ) {
      return appleSheet();
    }
    return browser(client, provider, redirectTo);
  };
}

async function appleSheet(): Promise<ProviderResult> {
  // Apple gets the hash; Supabase gets the raw nonce and checks they match.
  const nonce = Crypto.randomUUID();
  const hashed = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce);
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashed,
    });
    if (!credential.identityToken) return { kind: 'failed' };
    return {
      kind: 'id_token',
      provider: 'apple',
      token: credential.identityToken,
      nonce,
      // One-time, valid five minutes: exchanged by apple-token right after sign-in.
      ...(credential.authorizationCode ? { authorizationCode: credential.authorizationCode } : {}),
    };
  } catch (thrown) {
    const code = (thrown as { code?: unknown } | null)?.code;
    return code === 'ERR_REQUEST_CANCELED' ? { kind: 'cancelled' } : { kind: 'failed' };
  }
}

async function browser(
  client: Client,
  provider: Provider,
  redirectTo: string,
): Promise<ProviderResult> {
  const onWeb = Platform.OS === 'web';
  const { data, error } = await client.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: !onWeb },
  });
  if (error) return { kind: 'failed' };
  if (onWeb) return { kind: 'redirected' };
  if (!data.url) return { kind: 'failed' };
  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type === 'success') return readRedirect(result.url);
  if (result.type === 'cancel' || result.type === 'dismiss') return { kind: 'cancelled' };
  return { kind: 'failed' };
}

/**
 * The App Store or Google Play age signal. On Android the person is first
 * asked to share it; on iOS the system sheet asks. Declining, an error, an
 * old OS, web or a build without the module all give 'unknown', and the
 * declared date decides alone. The package loads on use, and only after
 * hasNativeModule says yes: where the module is missing (Expo Go), requiring
 * it stops the app, even inside try/catch.
 */
export const readStoreAgeSignal: AgeSignalReader = async () => {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return 'unknown';
  if (!hasNativeModule('ExpoAgeRange')) return 'unknown';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const AgeRange = require('expo-age-range') as typeof import('expo-age-range');
  try {
    if (Platform.OS === 'android') {
      const status = await AgeRange.requestAgeSignalsAccessAsync();
      if (status !== 'SHARED') return 'unknown';
    }
    const range = await AgeRange.requestAgeRangeAsync({ threshold1: 18 });
    return signalFromRange(range);
  } catch {
    return 'unknown';
  }
};

export { AdminOnly, StaffOnly } from './components/AdminOnly';
export { DeleteAccount, type DeleteAccountProps } from './components/DeleteAccount';
export { DeletionPending, type DeletionPendingProps } from './components/DeletionPending';
export { InviteCodes } from './components/InviteCodes';
export { PendingAccounts } from './components/PendingAccounts';
export { SignupModeSetting } from './components/SignupModeSetting';
export { SignOutButton, type SignOutButtonProps } from './components/SignOutButton';
export { Moderators, type ModeratorsProps } from './components/Moderators';
export { RulesPublisher } from './components/RulesPublisher';
