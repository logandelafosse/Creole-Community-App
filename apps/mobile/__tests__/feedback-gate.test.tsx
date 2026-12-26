// Decision 16 through the real gate: an account with a session at a gate step
// has no Settings screen, and the gate sends it away from sign-in, so "Need
// help? Tell the team" under its step is its way to the team, as a member.
import { DEVICE_ID_KEY, dropHeldFeedback, type FeedbackSettings } from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { createGateController, type GateController } from '@/gate/controller';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';
import { memoryLanguageStore } from '../test-utils/gateFakes';

const LINK = 'Need help? Tell the team';
const VISITOR_LINK = 'Trouble signing in? Tell the team';

let mockSession: string | null = 'a1';
let mockState = 'pending_approval';
let mockRulesDue: number | null = null;
// What a settings read answers, taken when it starts; while set, it waits.
let mockSettings: Result<unknown> = ok([]);
let mockSettingsGate: Promise<void> | null = null;
const settingsRow = (s: Partial<Record<keyof FeedbackSettings, boolean>> = {}) =>
  ok([
    {
      enabled: s.enabled ?? true,
      visitor_enabled: s.visitorEnabled ?? true,
      attach_member_code: true,
      screenshots_enabled: true,
      max_text_chars: 2000,
      max_screenshots: 3,
      crash_exception: true,
    },
  ]);
const mockRpc = jest.fn(async (name: string): Promise<Result<unknown>> => {
  if (name === 'get_gate') {
    return ok([
      { state: mockState, rules_version_due: mockRulesDue, ui_language: 'en', purge_at: null },
    ]);
  }
  if (name === 'feedback_settings') {
    const answer = mockSettings;
    if (mockSettingsGate) await mockSettingsGate;
    return answer;
  }
  if (name === 'feedback_quota') {
    return ok([{ daily_limit: 5, used: 0, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);
  }
  if (name === 'list_sign_in_methods') return ok([{ id: 'email' }]);
  return ok([]);
});
const mockInvoke = jest.fn(
  async (_name: string, _body: Record<string, unknown>): Promise<Result<unknown>> =>
    ok({ reference: '7KQ-4M2' }),
);
const mockClient = {
  rpc: mockRpc,
  view: async () => ok([]),
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockSession ? { user: { id: mockSession } } : null },
      error: null,
    }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
} as unknown as Client;
jest.mock('@/session', () => ({
  getClient: () => mockClient,
  getProviderAdapter: () => null,
  getAgeSignalReader: () => null,
}));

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

// These have their own tests.
jest.mock('@/push', () => ({ PushSetup: () => null }));
jest.mock('@/feedback/ask', () => ({ AskToSendFeedback: () => null }));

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
import AppLayout from '../app/(app)/_layout';
import GateLayout from '../app/(gate)/_layout';
import Index from '../app/index';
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

async function open(initialUrl: string) {
  mockGate = createGateController({
    client: mockClient,
    languageStore: memoryLanguageStore('en').store,
  });
  mockGate.start();
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      index: Index,
      '(app)/_layout': AppLayout,
      '(app)/home': stub('home'),
      '(app)/settings': stub('settings'),
      '(gate)/_layout': GateLayout,
      '(gate)/approval': require('../app/(gate)/approval').default,
      '(gate)/deletion': require('../app/(gate)/deletion').default,
      '(gate)/closed': require('../app/(gate)/closed').default,
      '(gate)/sign-in': require('../app/(gate)/sign-in').default,
      '(gate)/language': require('../app/(gate)/language').default,
      'feedback/index': stub('choose'),
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': require('../app/feedback/review').default,
      'feedback/sent': require('../app/feedback/sent').default,
    },
    { initialUrl },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

/** Lets every read the screen started land. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
const link = () => screen.findByRole('button', { name: LINK });
/** On the step's screen, once its settings read has landed: no link. */
async function expectNoLink(header: string) {
  await screen.findByRole('header', { name: header });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_settings', {}));
  await settle();
  expect(screen.queryByRole('button', { name: LINK })).toBeNull();
}

beforeEach(() => {
  mockSession = 'a1';
  mockState = 'pending_approval';
  mockRulesDue = null;
  mockSettings = settingsRow();
  mockSettingsGate = null;
  mockRpc.mockClear();
  mockInvoke.mockClear();
  mockData.clear();
  dropHeldFeedback();
});

describe('an account waiting for approval', () => {
  test('the link under its step opens the member flow, with "Signing in" chosen', async () => {
    await open('/approval');
    await screen.findByRole('header', { name: 'Almost there' });
    expectAccessible(screen.toJSON() as never);
    await fireEvent.press(await link());
    expect(await screen.findByLabelText('What happened?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Where in the app? (optional), Signing in' }));
    await settle();
    // Not active: no screenshots (US-FB-04).
    expect(screen.queryByText('Screenshots')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Still waiting');
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    await screen.findByRole('button', { name: 'Send to the team' });
    // A member's review: the email switch, no visitor's address.
    expect(screen.getByRole('switch', { name: 'Let the team email me' })).toBeTruthy();
    expect(screen.queryByLabelText('Email for a reply (optional)')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
    await screen.findByRole('header', { name: 'Thanks. The team has it.' });
    expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({
      signed_in: true,
      area: 'sign_in',
      device_id: null,
      reply_email: null,
    });
    expect(mockData.has(DEVICE_ID_KEY)).toBe(false);
    // Done goes back to the step, not to Settings, which this account can't open yet.
    expect(screen.queryByRole('button', { name: 'Back to settings' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    await screen.findByRole('header', { name: 'Almost there' });
    expect(mockGate.resume()).toBeNull();
    // Once through, the app opens at Home.
    mockState = 'active';
    await act(() => mockGate.refresh());
    expect(await screen.findByText('home stand-in')).toBeTruthy();
  });

  test('kept for later, the item is saved and its step is back on screen', async () => {
    mockInvoke.mockResolvedValueOnce(err('network'));
    await open('/approval');
    await fireEvent.press(await link());
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Still waiting');
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Okay' }));
    await screen.findByRole('header', { name: 'Almost there' });
    expect(mockGate.resume()).toBeNull();
  });

  test('hidden while feedback is off', async () => {
    mockSettings = settingsRow({ enabled: false });
    await open('/approval');
    await expectNoLink('Almost there');
  });

  test('shown while signed-out feedback is off: a session makes a member', async () => {
    mockSettings = settingsRow({ visitorEnabled: false });
    await open('/approval');
    expect(await link()).toBeTruthy();
  });

  test('hidden until the settings are read; a read that failed shows it, as on error screens', async () => {
    const late = deferred<void>();
    mockSettingsGate = late.promise;
    mockSettings = err('network');
    await open('/approval');
    await screen.findByRole('header', { name: 'Almost there' });
    await settle();
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
    await act(async () => {
      void late.resolve();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(await link()).toBeTruthy();
  });

  test('back from the form, the step and its link are still there', async () => {
    await open('/approval');
    await fireEvent.press(await link());
    await screen.findByLabelText('What happened?');
    await act(() => router.back());
    expect(await link()).toBeTruthy();
  });
});

test('an account whose deletion is pending: the link, with no part of the app chosen', async () => {
  mockState = 'deletion_pending';
  await open('/deletion');
  await fireEvent.press(await link());
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Changed my mind');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
  await screen.findByRole('header', { name: 'Thanks. The team has it.' });
  expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({ signed_in: true, area: null });
});

test('an under-age account on the closing screen: no link (the server refuses it)', async () => {
  mockState = 'age_ineligible';
  await open('/closed');
  await screen.findByRole('header', { name: 'Thanks for your interest' });
  await settle();
  expect(screen.queryByRole('button', { name: LINK })).toBeNull();
});

test('a visitor: the sign-in screen keeps its own link, and no other step shows one', async () => {
  mockSession = null;
  await open('/sign-in');
  expect(await screen.findByRole('button', { name: VISITOR_LINK })).toBeTruthy();
  expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  await act(() => router.push('/language'));
  await screen.findByRole('button', { name: 'Continue' });
  await settle();
  expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  expect(screen.queryByRole('button', { name: VISITOR_LINK })).toBeNull();
});
