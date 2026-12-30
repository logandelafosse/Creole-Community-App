import { createFeedbackStore, feedbackOwner, newFeedback } from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { AskToSendFeedback } from '@/feedback/ask';

import { deferred } from '../../../tools/jest/deferred';

let mockAccount: string | null = 'a1';
const quota = (used: number) =>
  ok([{ daily_limit: 5, used, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);
const mockRpc = jest.fn(async (_name: string, _args?: unknown): Promise<Result<unknown>> =>
  quota(0),
);
const mockInvoke = jest.fn(async () => ok({ reference: '7KQ-4M2' }));
// Session changes, as supabase-js reports them to onAuthStateChange.
type AuthListener = (event: string, session: { user: { id: string } } | null) => void;
let mockAuthListeners: AuthListener[] = [];
const switchAccount = (account: string | null) =>
  act(async () => {
    mockAccount = account;
    for (const l of mockAuthListeners) {
      l(account ? 'SIGNED_IN' : 'SIGNED_OUT', account ? { user: { id: account } } : null);
    }
  });
const mockClient = {
  rpc: mockRpc,
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockAccount ? { user: { id: mockAccount } } : null },
    }),
    onAuthStateChange: (listener: AuthListener) => {
      mockAuthListeners.push(listener);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              mockAuthListeners = mockAuthListeners.filter((l) => l !== listener);
            },
          },
        },
      };
    },
  },
} as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-2222-4333-8444-555555555555' }));

// The app's state changes, as AppState reports them.
let changeListeners: ((s: AppStateStatus) => void)[] = [];
const goTo = (state: AppStateStatus) =>
  act(async () => {
    for (const l of changeListeners) l(state);
  });

let member = true;
let rendered: Awaited<ReturnType<typeof renderRouter>>;
function Root() {
  return (
    <>
      <AskToSendFeedback member={member} />
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}
const stub = (name: string) =>
  function Stub() {
    return <Text>{name} stand-in</Text>;
  };

async function open(url = '/home') {
  rendered = await renderRouter(
    {
      _layout: Root,
      home: stub('home'),
      'feedback/history': stub('history'),
      'feedback/review': stub('review'),
    },
    { initialUrl: url },
  );
  await act(async () => undefined);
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
const quotaReads = () => mockRpc.mock.calls.filter((c) => c[0] === 'feedback_quota').length;

beforeEach(() => {
  mockAccount = 'a1';
  member = true;
  mockData.clear();
  mockRpc.mockReset();
  mockRpc.mockImplementation(async () => quota(0));
  mockInvoke.mockClear();
  changeListeners = [];
  mockAuthListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    changeListeners.push(listener as (s: AppStateStatus) => void);
    return {
      remove: () => {
        changeListeners = changeListeners.filter((l) => l !== listener);
      },
    } as never;
  });
});

test('with waiting items and a read that worked, it asks once; nothing is sent', async () => {
  await saveWaiting();
  await open();
  expect(askTitle()).toBeTruthy();
  expect(
    screen.getByText(
      'Feedback you saved on this phone is waiting to send. Everyone will be able to read it, so check it before it goes.',
    ),
  ).toBeTruthy();
  for (const name of ['Review', 'Not now']) {
    expect(screen.getByRole('button', { name }).props.accessibilityLabel).toBe(name);
  }
  expect(quotaReads()).toBe(1);
  expect(mockInvoke).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  expect(askTitle()).toBeNull();
  // Still the same foreground: no second ask, no second read.
  await goTo('active');
  expect(askTitle()).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalled();
  await expect(createFeedbackStore(mockStorage).list('a1')).resolves.toHaveLength(1);
});

test('the next foreground asks again; Review opens the history and sends nothing', async () => {
  await saveWaiting();
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  await goTo('background');
  await goTo('active');
  expect(askTitle()).toBeTruthy();
  expect(quotaReads()).toBe(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Review' }));
  expect(await screen.findByText('history stand-in')).toBeTruthy();
  expect(askTitle()).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalled();
});

test('nothing waiting: no read and no question', async () => {
  await open();
  expect(askTitle()).toBeNull();
  expect(quotaReads()).toBe(0);
});

test('offline (the read failed) or at the daily limit: no question', async () => {
  await saveWaiting();
  mockRpc.mockImplementation(async () => err('network'));
  await open();
  expect(askTitle()).toBeNull();
  mockRpc.mockImplementation(async () => quota(5));
  await goTo('background');
  await goTo('active');
  expect(quotaReads()).toBe(2);
  expect(askTitle()).toBeNull();
  // Back online: this foreground asks.
  mockRpc.mockImplementation(async () => quota(1));
  await goTo('background');
  await goTo('active');
  expect(askTitle()).toBeTruthy();
});

test("another account's waiting items don't ask", async () => {
  await saveWaiting('a2');
  await open();
  expect(askTitle()).toBeNull();
  expect(quotaReads()).toBe(0);
});

test('an account not past the gate is not asked', async () => {
  await saveWaiting('a1');
  member = false;
  await open();
  expect(askTitle()).toBeNull();
  expect(quotaReads()).toBe(0);
});

test('a read that finishes after the shell closed changes nothing', async () => {
  await saveWaiting();
  const late = deferred<Result<unknown>>();
  mockRpc.mockImplementation(() => late.promise);
  await open();
  await act(async () => rendered.unmount());
  await settle(late, quota(0));
  expect(askTitle()).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalled();
});

test.each([
  ['another account signed in', 'a2'],
  ['the account signed out', null],
])('a read that finishes after %s asks nothing', async (_case, next) => {
  await saveWaiting('a1');
  const late = deferred<Result<unknown>>();
  mockRpc.mockImplementation(() => late.promise);
  await open();
  expect(quotaReads()).toBe(1);
  await switchAccount(next);
  await settle(late, quota(0));
  expect(askTitle()).toBeNull();
  // The new account has nothing waiting: no read of its own, and nothing sent.
  expect(quotaReads()).toBe(1);
  expect(mockInvoke).not.toHaveBeenCalled();
});

test("another account's own waiting items ask with its own read, once", async () => {
  await saveWaiting('a1');
  await saveWaiting('a2');
  const late = deferred<Result<unknown>>();
  mockRpc.mockImplementationOnce(() => late.promise);
  await open();
  await switchAccount('a2');
  expect(quotaReads()).toBe(2);
  expect(askTitle()).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  // a1's answer, late: it doesn't ask again.
  await settle(late, quota(0));
  expect(askTitle()).toBeNull();
});

test('two foregrounds in quick succession: one read, and it asks once, for the newest', async () => {
  await saveWaiting();
  const late = deferred<Result<unknown>>();
  mockRpc.mockImplementation(() => late.promise);
  await open();
  await goTo('background');
  await goTo('active');
  expect(quotaReads()).toBe(1);
  await settle(late, quota(0));
  expect(askTitle()).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  // The answer was the newest foreground's: no second question on it.
  await act(async () => undefined);
  expect(askTitle()).toBeNull();
  // The next foreground reads again.
  mockRpc.mockImplementation(async () => quota(0));
  await goTo('background');
  await goTo('active');
  expect(quotaReads()).toBe(2);
  expect(askTitle()).toBeTruthy();
});

test('an inactive spell (Control Center, Face ID, a permission dialog) is not a new foreground', async () => {
  await saveWaiting();
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  await goTo('inactive');
  await goTo('active');
  expect(askTitle()).toBeNull();
  expect(quotaReads()).toBe(1);
  // On the way to the background iOS passes through inactive: that one counts.
  await goTo('inactive');
  await goTo('background');
  await goTo('active');
  expect(askTitle()).toBeTruthy();
  expect(quotaReads()).toBe(2);
});

test('on the feedback screens it does not ask over them', async () => {
  await saveWaiting();
  await open('/feedback/review');
  expect(askTitle()).toBeNull();
});
