// The question about saved feedback, through the real gate and layouts: a
// sign-in asks it once; opening the app signed in, or coming back to it, never.
import { createFeedbackStore, feedbackOwner, newFeedback } from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { createGateController, type GateController } from '@/gate/controller';

import { deferred } from '../../../tools/jest/deferred';
import { watchGate } from '../../../tools/jest/watchGate';
import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

const quota = (used: number) =>
  ok([{ daily_limit: 5, used, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);
const mockQuota = jest.fn(async (): Promise<Result<unknown>> => quota(0));
const mockInvoke = jest.fn(async () => ok({ reference: '7KQ-4M2' }));

// The account, and its session changes as supabase-js reports them to every listener.
type AuthListener = (event: string, session: { user: { id: string } } | null) => void;
let authListeners: AuthListener[] = [];
let fake: ReturnType<typeof fakeAccountClient>;
let mockClient: Client;
const setAccount = (id: string | null) =>
  act(async () => {
    fake.account.signedIn = id !== null;
    if (id) fake.account.id = id;
    for (const l of [...authListeners]) {
      l(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
    }
  });
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-2222-4333-8444-555555555555' }));
jest.mock('@/push', () => ({ PushSetup: () => null }));

let mockGate: GateController;
jest.mock('@/gate/appGate', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  return {
    get appGate() {
      return mockGate;
    },
    useGateDecision: () =>
      useSyncExternalStore(mockGate.subscribe, mockGate.decision, mockGate.decision),
  };
});

/* eslint-disable import/first -- the layouts load after the mocks above */
import AppLayout from '../app/(app)/_layout';
import GateLayout from '../app/(gate)/_layout';
import Index from '../app/index';
/* eslint-enable import/first */

// The app's state changes, as AppState reports them.
let changeListeners: ((s: AppStateStatus) => void)[] = [];
const goTo = (state: AppStateStatus) =>
  act(async () => {
    for (const l of [...changeListeners]) l(state);
  });
async function comeBack() {
  await goTo('inactive');
  await goTo('background');
  await goTo('active');
}

function Root() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}
const stub = (name: string) =>
  function Stub() {
    return <Text>{name} stand-in</Text>;
  };

/** Opens the app, signed in with a kept session or not, and lets its reads land. */
async function open(account: Parameters<typeof fakeAccountClient>[0]) {
  fake = fakeAccountClient({ id: 'a1', ...account });
  mockClient = {
    ...fake.client,
    invoke: mockInvoke,
    rpc: (name: string, args: Record<string, unknown>) =>
      name === 'feedback_quota' ? mockQuota() : fake.client.rpc(name as never, args as never),
    auth: {
      getSession: fake.client.auth.getSession,
      onAuthStateChange: (listener: AuthListener) => {
        authListeners.push(listener);
        const unsubscribe = () => {
          authListeners = authListeners.filter((l) => l !== listener);
        };
        return { data: { subscription: { unsubscribe } } };
      },
    },
  } as unknown as Client;
  mockGate = createGateController({
    client: mockClient,
    languageStore: memoryLanguageStore('en').store,
  });
  mockGate.start();
  const app = await renderRouter(
    {
      _layout: Root,
      index: Index,
      '(app)/_layout': AppLayout,
      '(app)/home': stub('home'),
      '(gate)/_layout': GateLayout,
      '(gate)/sign-in': stub('sign-in'),
      '(gate)/rules': stub('rules'),
      'feedback/history': stub('history'),
      'feedback/review': stub('review'),
    },
    { initialUrl: '/' },
  );
  await settled();
  return app;
}
const settled = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

/** The app open at sign-in, then `id` signs in and Home opens. */
async function signIn(id = 'a1') {
  await setAccount(id);
  await screen.findByText('home stand-in');
  await settled();
}

async function saveWaiting(account = 'a1') {
  const item = newFeedback({ kind: 'problem', text: 'Blank feed' }, () => 'id-1');
  await createFeedbackStore(mockStorage).save(feedbackOwner(account), item, 'offline');
}

// The router's test renderer runs fake timers: settle an answer without one.
const settle = <T,>(late: { resolve: (v: T) => Promise<void> }, value: T) =>
  act(async () => {
    void late.resolve(value);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });

const askTitle = () => screen.queryByRole('header', { name: 'Send your saved feedback?' });
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  mockData.clear();
  mockQuota.mockReset();
  mockQuota.mockImplementation(async () => quota(0));
  mockInvoke.mockClear();
  changeListeners = [];
  authListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    changeListeners.push(listener as (s: AppStateStatus) => void);
    return {
      remove: () => {
        changeListeners = changeListeners.filter((l) => l !== listener);
      },
    } as never;
  });
});

afterEach(() => jest.restoreAllMocks());

test('a sign-in with waiting items asks once; nothing is sent', async () => {
  await saveWaiting();
  await open({ signedIn: false });
  expect(screen.getByText('sign-in stand-in')).toBeTruthy();
  expect(askTitle()).toBeNull();

  await signIn();
  expect(askTitle()).toBeTruthy();
  expect(
    screen.getByText(
      'Feedback you saved on this phone is waiting to send. Everyone will be able to read it, so check it before it goes.',
    ),
  ).toBeTruthy();
  for (const name of ['Review', 'Not now']) {
    expect(screen.getByRole('button', { name }).props.accessibilityLabel).toBe(name);
  }
  expect(mockQuota).toHaveBeenCalledTimes(1);

  await press('Not now');
  expect(askTitle()).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalled();
  await expect(createFeedbackStore(mockStorage).list('a1')).resolves.toHaveLength(1);
});

test('coming back from the background after a sign-in does not ask again', async () => {
  await saveWaiting();
  await open({ signedIn: false });
  await signIn();
  await press('Not now');
  await comeBack();
  await comeBack();
  expect(askTitle()).toBeNull();
  expect(mockQuota).toHaveBeenCalledTimes(1);
});

test('the app opened with a kept session asks nothing, then or on a later return', async () => {
  await saveWaiting();
  await open({ signedIn: true });
  expect(screen.getByText('home stand-in')).toBeTruthy();
  expect(askTitle()).toBeNull();
  await comeBack();
  expect(askTitle()).toBeNull();
  // A renewed session is reported as "signed in" too.
  await setAccount('a1');
  await settled();
  expect(askTitle()).toBeNull();
  expect(mockQuota).not.toHaveBeenCalled();
});

test('the next sign-in asks again; Review opens the history and sends nothing', async () => {
  await saveWaiting();
  await open({ signedIn: true });
  // The session ended by itself, so the feedback stayed.
  await setAccount(null);
  await screen.findByText('sign-in stand-in');
  await signIn();
  expect(askTitle()).toBeTruthy();
  await press('Review');
  expect(await screen.findByText('history stand-in')).toBeTruthy();
  expect(askTitle()).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalled();
});

test('a sign-in with steps left asks once the app opens, and not after a later step', async () => {
  await saveWaiting();
  await open({ signedIn: false, state: 'pending_rules' });
  await setAccount('a1');
  await screen.findByText('rules stand-in');
  expect(askTitle()).toBeNull();
  expect(mockQuota).not.toHaveBeenCalled();
  fake.account.state = 'active';
  await act(async () => mockGate.refresh());
  await screen.findByText('home stand-in');
  await settled();
  expect(askTitle()).toBeTruthy();
  await press('Not now');

  // New rules close the app and open it again: no sign-in.
  fake.account.rulesVersionDue = 2;
  await act(async () => mockGate.refresh());
  await screen.findByText('rules stand-in');
  fake.account.rulesVersionDue = null;
  await act(async () => mockGate.refresh());
  await screen.findByText('home stand-in');
  await settled();
  expect(askTitle()).toBeNull();
  expect(mockQuota).toHaveBeenCalledTimes(1);
});

test('nothing waiting, or only for another account: no read and no question', async () => {
  await saveWaiting('a2');
  await open({ signedIn: false });
  await signIn('a1');
  expect(askTitle()).toBeNull();
  expect(mockQuota).not.toHaveBeenCalled();
});

test.each([
  ['the read failed', async () => err('network')],
  ['at the daily limit', async () => quota(5)],
])('%s: no question until the next sign-in', async (_case, answer) => {
  await saveWaiting();
  mockQuota.mockImplementation(answer);
  await open({ signedIn: false });
  await signIn();
  expect(mockQuota).toHaveBeenCalledTimes(1);
  expect(askTitle()).toBeNull();
  mockQuota.mockImplementation(async () => quota(1));
  await comeBack();
  expect(askTitle()).toBeNull();
  expect(mockQuota).toHaveBeenCalledTimes(1);
  await setAccount(null);
  await screen.findByText('sign-in stand-in');
  await signIn();
  expect(askTitle()).toBeTruthy();
});

test('a read that finishes after the app closed changes nothing', async () => {
  await saveWaiting();
  const late = deferred<Result<unknown>>();
  mockQuota.mockImplementation(() => late.promise);
  const { outcomes, applied } = watchGate('ask');
  const app = await open({ signedIn: false });
  await signIn();
  await act(async () => app.unmount());
  await settle(late, quota(0));
  await expect(Promise.all(outcomes)).resolves.toEqual([false]);
  expect(applied).not.toHaveBeenCalled();
});

test('a read that finishes after the account signed out asks nothing', async () => {
  await saveWaiting();
  const late = deferred<Result<unknown>>();
  mockQuota.mockImplementationOnce(() => late.promise);
  await open({ signedIn: false });
  await signIn();
  await setAccount(null);
  await screen.findByText('sign-in stand-in');
  await settle(late, quota(0));
  expect(askTitle()).toBeNull();
});

test("another account that signs in is asked for its own items, not by the first one's read", async () => {
  await saveWaiting('a1');
  await saveWaiting('a2');
  const late = deferred<Result<unknown>>();
  mockQuota.mockImplementationOnce(() => late.promise);
  await open({ signedIn: false });
  await signIn('a1');
  await signIn('a2');
  expect(mockQuota).toHaveBeenCalledTimes(2);
  expect(askTitle()).toBeTruthy();
  await press('Not now');
  await settle(late, quota(0));
  expect(askTitle()).toBeNull();
});

test('it does not ask over the feedback screens', async () => {
  await saveWaiting();
  const late = deferred<Result<unknown>>();
  mockQuota.mockImplementation(() => late.promise);
  await open({ signedIn: false });
  await signIn();
  await act(async () => router.push('/feedback/review'));
  await settle(late, quota(0));
  expect(screen.getByText('review stand-in')).toBeTruthy();
  expect(askTitle()).toBeNull();
});
