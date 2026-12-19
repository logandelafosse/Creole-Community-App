import type { Client } from '@kv/kernel';
import { inExpoGo } from '@kv/kernel/native';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { createProviderAdapter, readStoreAgeSignal } from '../../native';

jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  inExpoGo: jest.fn(() => false),
}));
jest.mock('expo-apple-authentication', () => ({
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
  isAvailableAsync: jest.fn(async () => true),
  signInAsync: jest.fn(async () => ({ identityToken: 'apple-id-token' })),
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  randomUUID: () => 'raw-nonce',
  digestStringAsync: jest.fn(async () => 'hashed-nonce'),
}));
jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(async (_url: string, back: string) => ({
    type: 'success',
    url: `${back}?code=one-time`,
  })),
}));
// The age signal module as Expo Go might lack it: loading it throws.
jest.mock('expo-age-range', () => {
  throw new Error("Cannot find native module 'ExpoAgeRange'");
});

const goApp = jest.mocked(inExpoGo);
const apple = jest.mocked(AppleAuthentication);
const browser = jest.mocked(WebBrowser);
const BACK = 'exp://192.168.1.5:8081/--/auth/callback';

function fakeClient() {
  const signInWithOAuth = jest.fn(async () => ({
    data: { url: 'https://project.supabase.co/auth/v1/authorize?provider=apple' },
    error: null,
  }));
  return { client: { auth: { signInWithOAuth } } as unknown as Client, signInWithOAuth };
}

const os = Platform.OS;
const setOs = (value: typeof Platform.OS) =>
  Object.defineProperty(Platform, 'OS', { value, configurable: true });

beforeEach(() => setOs('ios'));
afterEach(() => {
  setOs(os);
  goApp.mockReturnValue(false);
  jest.clearAllMocks();
});

describe('createProviderAdapter', () => {
  test('a development or store build on iOS uses the Apple sheet', async () => {
    const { client, signInWithOAuth } = fakeClient();
    const result = await createProviderAdapter(client, BACK)('apple');
    expect(result).toEqual({
      kind: 'id_token',
      provider: 'apple',
      token: 'apple-id-token',
      nonce: 'raw-nonce',
    });
    expect(signInWithOAuth).not.toHaveBeenCalled();
  });

  test("Expo Go signs in with Apple in the browser, since the sheet's token names Expo Go", async () => {
    goApp.mockReturnValue(true);
    const { client, signInWithOAuth } = fakeClient();
    const result = await createProviderAdapter(client, BACK)('apple');
    expect(apple.signInAsync).not.toHaveBeenCalled();
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: 'apple',
      options: { redirectTo: BACK, skipBrowserRedirect: true },
    });
    expect(browser.openAuthSessionAsync).toHaveBeenCalledWith(expect.any(String), BACK);
    expect(result).toEqual({ kind: 'code', code: 'one-time' });
  });
});

describe('readStoreAgeSignal', () => {
  test("a build without the age signal module reads 'unknown' instead of crashing", async () => {
    setOs('android');
    await expect(readStoreAgeSignal()).resolves.toBe('unknown');
    setOs('ios');
    await expect(readStoreAgeSignal()).resolves.toBe('unknown');
  });
});
