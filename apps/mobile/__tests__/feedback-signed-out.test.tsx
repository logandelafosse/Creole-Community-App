// "Please sign in again" (US-FB-11) through the real gate: the session ends
// while a send is out, whichever way supabase-js reports it.
import { createFeedbackStore, dropHeldFeedback, holdFeedback, newFeedback } from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { createGateController, type GateController } from '@/gate/controller';

import { deferred } from '../../../tools/jest/deferred';
import { memoryLanguageStore } from '../test-utils/gateFakes';

// A member signed in on this phone. The auth fake keeps every listener, as
// supabase-js does: the gate and the feedback screens each watch the session.
type Listener = (event: string, session: { user: { id: string } } | null) => void;
let mockSession: string | null = 'a1';
let mockListeners: Listener[] = [];
const emit = (event: string) => {
  for (const l of mockListeners) l(event, mockSession ? { user: { id: mockSession } } : null);
};
const mockSignOut = jest.fn(async (_opts?: { scope?: string }) => {
  mockSession = null;
  emit('SIGNED_OUT');
  return { error: null };
});
const mockInvoke = jest.fn(async (): Promise<Result<unknown>> => ok({ reference: '7KQ-4M2' }));
const mockClient = {
  rpc: async (name: string) =>
    name === 'get_gate'
      ? ok([{ state: 'active', rules_version_due: null, ui_language: 'en', purge_at: null }])
      : name === 'suggestions_due'
        ? ok(false)
        : ok([]),
  view: async (name: string) =>
    name === 'my_profile'
      ? ok([{ actor_id: 'actor-1', languages: null, setup_done: true }])
      : ok([]),
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockSession ? { user: { id: mockSession } } : null },
      error: null,
    }),
    onAuthStateChange: (listener: Listener) => {
      mockListeners.push(listener);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              mockListeners = mockListeners.filter((l) => l !== listener);
            },
          },
        },
      };
    },
    signOut: mockSignOut,
  },
} as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({
  deviceStorage: () => mockStorage,
  deviceLanguageStore: () => ({ load: async () => 'en', save: async () => undefined }),
}));
let mockIds = 0;
jest.mock('expo-crypto', () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
}));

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

/* eslint-disable import/first -- the layout loads after the mocks above */
import GateLayout from '../app/(gate)/_layout';
/* eslint-enable import/first */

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

async function open() {
  mockGate = createGateController({
    client: mockClient,
    languageStore: memoryLanguageStore('en').store,
  });
  mockGate.start();
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      '(app)/home': stub('home'),
      '(app)/settings': stub('settings'),
      '(gate)/_layout': GateLayout,
      '(gate)/sign-in': stub('sign-in'),
      '(gate)/language': stub('language'),
      'feedback/index': stub('choose'),
      'feedback/history': stub('history'),
      'feedback/review': require('../app/feedback/review').default,
    },
    { initialUrl: '/feedback/review' },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

// The router's test renderer runs fake timers: settle an answer without one.
const settle = <T,>(late: { resolve: (v: T) => Promise<void> }, value: T) =>
  act(async () => {
    void late.resolve(value);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });

const store = () => createFeedbackStore(mockStorage);

beforeEach(() => {
  mockSession = 'a1';
  mockListeners = [];
  mockData.clear();
  mockInvoke.mockReset();
  mockSignOut.mockClear();
  dropHeldFeedback();
  holdFeedback(
    'a1',
    newFeedback({ kind: 'problem', text: 'Blank feed' }, () => `id-${++mockIds}`),
  );
});

test('supabase-js signs out before the function answers: "Please sign in again", then Sign in', async () => {
  const late = deferred<Result<unknown>>();
  mockInvoke.mockImplementation(() => late.promise);
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
  // The refresh token expired: the library clears the session, then the call is refused.
  await act(async () => {
    mockSession = null;
    emit('SIGNED_OUT');
  });
  await settle(late, err('unauthenticated'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByText('Please sign in again')).toBeTruthy();
  expect(screen.queryByText('choose stand-in')).toBeNull();
  // Saved under the account that wrote it, never as a visitor's.
  expect(await store().list('a1')).toEqual([
    expect.objectContaining({ state: 'waiting', savedWhy: 'session', text: 'Blank feed' }),
  ]);
  expect(await store().list(null)).toEqual([]);

  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText('sign-in stand-in')).toBeTruthy();
  expect(screen).toHavePathname('/sign-in');
  expect(await store().list('a1')).toHaveLength(1);
});

test('the server refused a session this phone still has: Sign in ends it here, keeping the feedback', async () => {
  mockInvoke.mockImplementation(async () => err('unauthenticated'));
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
  expect(await screen.findByText('Please sign in again')).toBeTruthy();
  expect(mockSignOut).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
  // Not bounced to Home by the gate: the session ended on this phone only.
  expect(await screen.findByText('sign-in stand-in')).toBeTruthy();
  expect(screen).toHavePathname('/sign-in');
  expect(screen.queryByText('home stand-in')).toBeNull();
  expect(mockSignOut.mock.calls).toEqual([[{ scope: 'local' }]]);
  expect(await store().list('a1')).toEqual([
    expect.objectContaining({ state: 'waiting', savedWhy: 'session' }),
  ]);
});

test('signed out with no send out: the item is not shown to whoever is here now', async () => {
  await open();
  await screen.findByRole('button', { name: 'Send to the team' });
  await act(async () => {
    mockSession = null;
    emit('SIGNED_OUT');
  });
  expect(await screen.findByText('choose stand-in')).toBeTruthy();
  expect(screen.queryByText('Blank feed')).toBeNull();
});
