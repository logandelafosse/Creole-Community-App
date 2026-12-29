import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Constants from 'expo-constants';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { report, type StorageAdapter } from '@kv/kernel';
import { t } from '@kv/localization';
import { DevVersion } from '@/dev/DevVersion';
import { TOLD_KEY, watchSignIns } from '@/dev/signIns';
import { TestError } from '@/dev/TestError';
import { isDevVersion } from '@/dev/version';

import { makeConfig } from '../app.config';
import { fakeAccountClient } from '../test-utils/gateFakes';

let mockClient: ReturnType<typeof fakeAccountClient>['client'] | null = null;
jest.mock('@kv/kernel', () => ({ ...jest.requireActual('@kv/kernel'), report: jest.fn() }));
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const mockKept = new Map<string, string>();
const mockStorage: StorageAdapter = {
  getItem: async (key) => mockKept.get(key) ?? null,
  setItem: async (key, value) => void mockKept.set(key, value),
  removeItem: async (key) => void mockKept.delete(key),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));

const config = Constants.expoConfig as { extra?: Record<string, unknown> };
const extraBefore = config.extra;
const runAs = (variant: 'development' | 'production') => {
  config.extra = makeConfig(variant).extra;
};
const renderApp = () =>
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 40, right: 0, bottom: 20, left: 0 }}>
      <DevVersion />
    </SafeAreaInsetsContext.Provider>,
  );
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  mockKept.clear();
  mockClient = null;
});
afterEach(() => {
  config.extra = extraBefore;
});

describe('isDevVersion', () => {
  test('is the app variant: dev only for the development one', () => {
    runAs('development');
    expect(isDevVersion()).toBe(true);
    runAs('production');
    expect(isDevVersion()).toBe(false);
  });

  test('a config that does not say is not dev', () => {
    config.extra = undefined;
    expect(isDevVersion()).toBe(false);
  });
});

describe('DevVersion', () => {
  test('the dev version says so, signed in or not', async () => {
    runAs('development');
    await renderApp();
    expect(screen.getByText(t('app.dev.label'))).toBeTruthy();
    expect(screen.queryByTestId('toast')).toBeNull();
    // Over the screens: it must never take a tap meant for them.
    const mark = screen.getByTestId('dev-version');
    expect(mark.props.pointerEvents).toBe('none');
    // At the foot of the phone's status bar (40 here).
    expect(mark).toHaveStyle({ top: 32 });
  });

  test('signing in shows that nothing there is permanent', async () => {
    runAs('development');
    const fake = fakeAccountClient({ signedIn: false });
    mockClient = fake.client;
    await renderApp();
    await settle();
    expect(screen.queryByTestId('toast')).toBeNull();
    await act(() => fake.setSignedIn(true));
    expect(await screen.findByText(t('app.dev.signedIn'))).toBeTruthy();
  });

  test('the version members use shows neither, and watches nothing', async () => {
    runAs('production');
    const fake = fakeAccountClient({ signedIn: false });
    mockClient = fake.client;
    await renderApp();
    await act(() => fake.setSignedIn(true));
    await settle();
    expect(screen.toJSON()).toBeNull();
    expect(mockKept.size).toBe(0);
  });
});

describe('TestError', () => {
  test('sends one error on purpose, and only the dev version has the button', async () => {
    runAs('development');
    await render(<TestError />);
    await fireEvent.press(screen.getByTestId('dev-test-error'));
    expect(screen.getByText(t('app.dev.testErrorSent'))).toBeTruthy();
    expect(jest.mocked(report).mock.calls).toEqual([
      [expect.any(Error), { module: 'app', code: 'test_error' }],
    ]);
    await screen.unmount();
    runAs('production');
    await render(<TestError />);
    expect(screen.toJSON()).toBeNull();
  });
});

describe('watchSignIns', () => {
  test('tells once a sign-in, not again when the app reopens signed in', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    const told = jest.fn();
    const stop = watchSignIns(fake.client, mockStorage, told);
    fake.setSignedIn(true);
    await waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    // A token refresh reports the same account again.
    fake.setSignedIn(true);
    await settle();
    expect(told).toHaveBeenCalledTimes(1);
    stop();
    watchSignIns(fake.client, mockStorage, told);
    await settle();
    expect(told).toHaveBeenCalledTimes(1);
  });

  test('a web sign-in that comes back by reloading the page is told', async () => {
    const told = jest.fn();
    watchSignIns(fakeAccountClient({ signedIn: true }).client, mockStorage, told);
    await waitFor(() => expect(told).toHaveBeenCalledTimes(1));
  });

  test('signing out and in again, or another account, is told again', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    const told = jest.fn();
    watchSignIns(fake.client, mockStorage, told);
    fake.setSignedIn(true);
    await settle();
    fake.setSignedIn(false);
    await settle();
    fake.setSignedIn(true);
    await waitFor(() => expect(told).toHaveBeenCalledTimes(2));
    fake.setSignedIn(true, 'acct-2');
    await waitFor(() => expect(told).toHaveBeenCalledTimes(3));
    fake.setSignedIn(false);
    await waitFor(() => expect(mockKept.has(TOLD_KEY)).toBe(false));
    expect(told).toHaveBeenCalledTimes(3);
  });

  test('says nothing after it stopped, even for a sign-in it was still reading', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    const told = jest.fn();
    const stop = watchSignIns(fake.client, mockStorage, told);
    fake.setSignedIn(true);
    stop();
    await settle();
    expect(told).not.toHaveBeenCalled();
  });

  test('a first read that ends after a sign-in does not undo it', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    let answer: () => void = () => undefined;
    fake.client.auth.getSession = () =>
      new Promise((resolve) => {
        answer = () => resolve({ data: { session: null }, error: null });
      });
    const told = jest.fn();
    watchSignIns(fake.client, mockStorage, told);
    fake.setSignedIn(true);
    answer();
    await settle();
    expect(told).toHaveBeenCalledTimes(1);
    expect(mockKept.get(TOLD_KEY)).toBe('acct-1');
  });

  test('opening offline with an expired session is not a sign-out', async () => {
    const fake = fakeAccountClient({ signedIn: true });
    const told = jest.fn();
    // What auth-js keeps while it reports no session.
    Object.assign(fake.client.auth, {
      storageKey: 'auth',
      storage: { getItem: async () => JSON.stringify({ user: { id: 'acct-1' } }) },
    });
    mockKept.set(TOLD_KEY, 'acct-1');
    watchSignIns(fake.client, mockStorage, told);
    fake.setSignedIn(false);
    await settle();
    expect(mockKept.get(TOLD_KEY)).toBe('acct-1');
    // Back online, the refreshed session is the same sign-in.
    fake.setSignedIn(true);
    await settle();
    expect(told).not.toHaveBeenCalled();
  });

  test('storage that fails leaves the sign-in alone', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    const told = jest.fn();
    const broken = { ...mockStorage, getItem: () => Promise.reject(new Error('locked')) };
    watchSignIns(fake.client, broken, told);
    fake.setSignedIn(true);
    await settle();
    expect(told).not.toHaveBeenCalled();
  });
});
