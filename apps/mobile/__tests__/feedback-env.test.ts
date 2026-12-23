import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';
import { isRunningInExpoGo } from 'expo';
import Constants from 'expo-constants';

import { phoneDetails as browserDetails } from '@/feedback/device.web';
import { appDetails, feedbackEnv, useFeedbackSession, useMayAttach } from '@/feedback/env';

import { deferred } from '../../../tools/jest/deferred';

const mockData = new Map<string, string>();
jest.mock('@/storage', () => ({
  deviceStorage: () => ({
    getItem: async (k: string) => mockData.get(k) ?? null,
    setItem: async (k: string, v: string) => void mockData.set(k, v),
    removeItem: async (k: string) => void mockData.delete(k),
  }),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-2222-4333-8444-555555555555' }));

jest.mock('expo-device', () => ({
  modelName: 'Pixel 8',
  manufacturer: 'Google',
  osName: 'POCO/vayu_eea/vayu:11/RKQ1',
  osVersion: '15',
}));
jest.mock('expo-application', () => ({ nativeBuildVersion: '42' }));

const config = Constants.expoConfig as { version?: string; extra?: Record<string, unknown> };
const saved = { version: config.version, extra: config.extra };
beforeEach(() => {
  config.version = '1.0.0';
  config.extra = { ...saved.extra, variant: 'prod' };
});
afterAll(() => {
  config.version = saved.version;
  config.extra = saved.extra;
});

test('the app details: version, build number, variant, platform and UI language', () => {
  expect(appDetails('fr')).toEqual({
    version: '1.0.0',
    build: '42',
    variant: 'prod',
    platform: 'ios',
    uiLanguage: 'fr',
  });
});

test('in Expo Go the build reads "Expo Go"', () => {
  jest.mocked(isRunningInExpoGo).mockReturnValue(true);
  expect(appDetails('en').build).toBe('Expo Go');
  jest.mocked(isRunningInExpoGo).mockReturnValue(false);
});

test('a member has no device id and no member code yet; a visitor has the device id', () => {
  const member = feedbackEnv('en', true, null);
  expect(member).toMatchObject({ signedIn: true, deviceId: null, memberCode: null });
  // The system is named by the app: on Android osName can be a build fingerprint.
  expect(member.device).toEqual({ model: 'Pixel 8', os: 'iOS 15' });
  const visitor = feedbackEnv('en', false, 'd1');
  expect(visitor).toMatchObject({ signedIn: false, deviceId: 'd1', memberCode: null });
});

test("never the phone's own name, which can hold a person's name", () => {
  const before = Constants.deviceName;
  Object.defineProperty(Constants, 'deviceName', { value: "Logan's phone", configurable: true });
  expect(JSON.stringify(feedbackEnv('en', true, null))).not.toContain('Logan');
  Object.defineProperty(Constants, 'deviceName', { value: before, configurable: true });
});

type Listener = (event: string, session: { user: { id: string } } | null) => void;
function sessionClient(account: string | null) {
  let listener: Listener = () => undefined;
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: account ? { user: { id: account } } : null },
      }),
      onAuthStateChange: (l: Listener) => {
        listener = l;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
  } as unknown as Client;
  return { client, emit: (...args: Parameters<Listener>) => listener(...args) };
}

describe('useFeedbackSession', () => {
  test('a member: the account, its owner and an env with no device id', async () => {
    const { client } = sessionClient('a1');
    const { result } = await renderHook(() => useFeedbackSession(client));
    await act(async () => undefined);
    expect(result.current).toMatchObject({
      account: 'a1',
      owner: { account: 'a1' },
      env: { signedIn: true, deviceId: null, memberCode: null },
    });
  });

  test('a visitor gets the device id kept on this phone', async () => {
    const { client } = sessionClient(null);
    const { result } = await renderHook(() => useFeedbackSession(client));
    await act(async () => undefined);
    expect(result.current).toMatchObject({
      account: null,
      env: { signedIn: false, deviceId: '11111111-2222-4333-8444-555555555555' },
    });
  });

  test('another account signing in replaces the account', async () => {
    const { client, emit } = sessionClient('a1');
    const { result } = await renderHook(() => useFeedbackSession(client));
    await act(async () => undefined);
    await act(async () => emit('SIGNED_IN', { user: { id: 'a2' } }));
    expect(result.current?.account).toBe('a2');
    await act(async () => emit('SIGNED_OUT', null));
    expect(result.current).toMatchObject({ account: null, env: { signedIn: false } });
  });
});

describe('the browser on web, from its user agent', () => {
  test.each([
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      { model: 'Firefox 133', os: 'Linux' },
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      { model: 'Edge 131', os: 'Windows' },
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
      { model: 'Safari 17', os: 'iOS 17.2' },
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      { model: 'Chrome 131', os: 'Android 15' },
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      { model: 'Safari 18', os: 'macOS' },
    ],
  ])('%s', (ua, details) => {
    expect(browserDetails(ua)).toEqual(details);
  });

  test('an agent it does not know gives nothing rather than a guess', () => {
    expect(browserDetails('curl/8.0')).toBeNull();
    expect(browserDetails('')).toBeNull();
  });
});

describe('useMayAttach', () => {
  const gateRow = (state: string) => ok([{ state, rules_version_due: null, ui_language: 'en' }]);
  const gateClient = (rpc: jest.Mock) => ({ rpc }) as unknown as Client;

  test('an active member may attach; a visitor and an account not active may not', async () => {
    const client = gateClient(jest.fn(async () => gateRow('active')));
    const member = await renderHook(() => useMayAttach(client, 'a1'));
    await act(async () => undefined);
    expect(member.result.current).toBe(true);

    const visitor = await renderHook(() => useMayAttach(client, null));
    expect(visitor.result.current).toBe(false);

    const suspended = gateClient(jest.fn(async () => gateRow('suspended')));
    const other = await renderHook(() => useMayAttach(suspended, 'a2'));
    await act(async () => undefined);
    expect(other.result.current).toBe(false);
  });

  test('a read that failed is made again when the screen comes back into view', async () => {
    const rpc = jest
      .fn()
      .mockResolvedValueOnce(err('network'))
      .mockResolvedValue(gateRow('active'));
    const client = gateClient(rpc);
    const hook = await renderHook(
      ({ focus }: { focus: number }) => useMayAttach(client, 'a1', focus),
      { initialProps: { focus: 1 } },
    );
    await act(async () => undefined);
    expect(hook.result.current).toBe(false);
    await hook.rerender({ focus: 2 });
    await act(async () => undefined);
    expect(hook.result.current).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    // Allowed once, it is not read again on the next focus.
    await hook.rerender({ focus: 3 });
    await act(async () => undefined);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(hook.result.current).toBe(true);
  });

  test('a read for an account that signed out says nothing about the next one', async () => {
    const first = deferred<Result<unknown[]>>();
    const rpc = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(gateRow('pending_rules'));
    const client = gateClient(rpc);
    const hook = await renderHook(
      ({ account }: { account: string | null }) => useMayAttach(client, account),
      { initialProps: { account: 'a1' } },
    );
    await hook.rerender({ account: 'a2' });
    await act(() => first.resolve(gateRow('active')));
    expect(hook.result.current).toBe(false);
  });
});
