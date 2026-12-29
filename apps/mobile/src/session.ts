// The app's one database client and sign-in adapter. Values come from the
// EAS environment at build time (EXPO_PUBLIC_*). A build without them has no
// client: sign-in shows that it is not set up instead of failing later. A
// device-test build (EXPO_PUBLIC_FAKE_ACCOUNT=1) uses the fake account client.
import { createClient, type Client } from '@kv/kernel';
import type { AgeSignalReader, ProviderAdapter } from '@kv/identity';
import { createProviderAdapter, readStoreAgeSignal } from '@kv/identity/native';
import { expoGoLink, inExpoGo } from '@kv/kernel/native';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { callFailed } from './gate/refusals';
import { deviceStorage } from './storage';
import { storyAnswered } from './stories';

let made = false;
let client: Client | null = null;
let adapter: ProviderAdapter | null = null;

/**
 * Where a browser sign-in returns: the app's own scheme, on web the site the
 * app is served from (its base path included, K104), or in Expo Go this dev
 * server's exp:// address (Expo Go can't open the app's scheme; the dev
 * project allows exp:// returns, docs/setup/auth.md).
 */
export function redirectUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    // Below a base path, the trailing slash is the address the host serves
    // index.html at; the Supabase allow-list holds this exact URL.
    const base = Constants.expoConfig?.experiments?.baseUrl;
    return window.location.origin + (base ? `${base}/` : '');
  }
  if (inExpoGo()) return expoGoLink('auth/callback');
  const scheme = Constants.expoConfig?.scheme;
  const name = Array.isArray(scheme) ? scheme[0] : scheme;
  return `${name ?? 'nouzot'}://auth/callback`;
}

function make() {
  made = true;
  // Device tests only (K33). Without the flag the bundler drops this branch,
  // and the export scan fails if the fake ever reaches a bundle.
  if (process.env.EXPO_PUBLIC_FAKE_ACCOUNT === '1') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fake = require('./fakeAccount') as typeof import('./fakeAccount');
    client = fake.createFakeAccountClient();
    return;
  }
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return;
  client = createClient({
    url,
    publishableKey,
    storage: deviceStorage(),
    detectSessionInUrl: Platform.OS === 'web',
    onFailure: callFailed,
    onAnswer: storyAnswered,
  });
  adapter = createProviderAdapter(client, redirectUrl());
}

/** The database client, or null when this build has no backend settings. */
export function getClient(): Client | null {
  if (!made) make();
  return client;
}

/** The provider step for Google and Apple, or null without a client. */
export function getProviderAdapter(): ProviderAdapter | null {
  if (!made) make();
  return adapter;
}

/** The app store's age signal for the age gate ('unknown' on web). */
export function getAgeSignalReader(): AgeSignalReader {
  return readStoreAgeSignal;
}
