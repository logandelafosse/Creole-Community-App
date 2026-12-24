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
// Whether this build carries the age signal module, and what the store answers.
const mockStore = {
  inBuild: true,
  fatalErrors: [] as string[],
  requestAgeSignalsAccessAsync: jest.fn(async () => 'SHARED'),
  requestAgeRangeAsync: jest.fn(async () => ({
    lowerBound: 18 as number | null,
    upperBound: null as number | null,
  })),
};
jest.mock('expo', () => {
  const expo = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...expo,
    requireOptionalNativeModule: (name: string) =>
      name === 'ExpoAgeRange' && !mockStore.inBuild ? null : expo.requireOptionalNativeModule(name),
  };
});
// Requiring the package without its native module, as Metro does it from a
// press: the error goes to ErrorUtils.reportFatalError (the red screen) and
// require returns undefined. Jest's own require would throw to the caller.
jest.mock('expo-age-range', () => {
  if (!mockStore.inBuild) {
    mockStore.fatalErrors.push("Cannot find native module 'ExpoAgeRange'");
    return undefined;
  }
  return {
    requestAgeSignalsAccessAsync: mockStore.requestAgeSignalsAccessAsync,
    requestAgeRangeAsync: mockStore.requestAgeRangeAsync,
  };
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
  mockStore.inBuild = true;
  mockStore.fatalErrors.length = 0;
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
  test.each(['android', 'ios'] as const)(
    "%s: a build without the age signal module reads 'unknown' and shows no error",
    async (platform) => {
      mockStore.inBuild = false;
      setOs(platform);
      const signal = await readStoreAgeSignal();
      expect(mockStore.fatalErrors).toEqual([]);
      expect(signal).toBe('unknown');
    },
  );

  test('Android asks to share the signal first, then reads it', async () => {
    setOs('android');
    await expect(readStoreAgeSignal()).resolves.toBe('adult');
    expect(mockStore.requestAgeSignalsAccessAsync).toHaveBeenCalledTimes(1);
    expect(mockStore.requestAgeRangeAsync).toHaveBeenCalledWith({ threshold1: 18 });
  });

  test("Android reads 'unknown' when the person doesn't share it", async () => {
    setOs('android');
    mockStore.requestAgeSignalsAccessAsync.mockResolvedValueOnce('NOT_SHARED');
    await expect(readStoreAgeSignal()).resolves.toBe('unknown');
    expect(mockStore.requestAgeRangeAsync).not.toHaveBeenCalled();
  });

  test('iOS reads the range at once, since its own sheet asks', async () => {
    setOs('ios');
    mockStore.requestAgeRangeAsync.mockResolvedValueOnce({ lowerBound: null, upperBound: 17 });
    await expect(readStoreAgeSignal()).resolves.toBe('minor');
    expect(mockStore.requestAgeSignalsAccessAsync).not.toHaveBeenCalled();
  });

  test("a store that fails to answer reads 'unknown'", async () => {
    setOs('ios');
    mockStore.requestAgeRangeAsync.mockRejectedValueOnce(new Error('declined'));
    await expect(readStoreAgeSignal()).resolves.toBe('unknown');
  });
});
