// The app's one database client and sign-in adapter. Values come from the
// EAS environment at build time (EXPO_PUBLIC_*). A build without them has no
// client: sign-in shows that it is not set up instead of failing later.
import { createClient, type Client } from '@kv/kernel';
import type { AgeSignalReader, ProviderAdapter } from '@kv/identity';
import { createProviderAdapter, readStoreAgeSignal } from '@kv/identity/native';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { deviceStorage } from './storage';

let made = false;
let client: Client | null = null;
let adapter: ProviderAdapter | null = null;

/** Where a browser sign-in returns: the app's own scheme, or this page on web. */
export function redirectUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return window.location.origin;
  const scheme = Constants.expoConfig?.scheme;
  const name = Array.isArray(scheme) ? scheme[0] : scheme;
  return `${name ?? 'creolecommunity'}://auth/callback`;
}

function make() {
  made = true;
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return;
  client = createClient({
    url,
    publishableKey,
    storage: deviceStorage(),
    detectSessionInUrl: Platform.OS === 'web',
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
