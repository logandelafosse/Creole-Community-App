// The signed-out way in (US-FB-13): "Trouble signing in? Tell the team" on the
// sign-in screen, the visitor's review with its optional reply address, Sent,
// and an item a visitor could not send offered again from the same link.
import {
  createFeedbackStore,
  DEVICE_ID_KEY,
  dropHeldFeedback,
  feedbackItemsKey,
  feedbackOwner,
  newFeedback,
} from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred, type Deferred } from '../../../tools/jest/deferred';

const LINK = 'Trouble signing in? Tell the team';
const SAVED = 'Send the feedback you saved';

let mockAccount: string | null = null;
let mockSettings: Result<unknown> = ok([]);
// While set, the settings read waits for it.
let mockSettingsGate: Promise<void> | null = null;
const settingsRow = (enabled = true, visitorEnabled = true) =>
  ok([
    {
      enabled,
      visitor_enabled: visitorEnabled,
      attach_member_code: true,
      screenshots_enabled: true,
      max_text_chars: 2000,
      max_screenshots: 3,
      crash_exception: true,
    },
  ]);
const mockRpc = jest.fn(async (name: string): Promise<Result<unknown>> => {
  if (name === 'list_sign_in_methods') return ok([{ id: 'email' }]);
  if (name === 'feedback_settings') {
    if (mockSettingsGate) await mockSettingsGate;
    return mockSettings;
  }
  if (name === 'feedback_quota') {
    return ok([{ daily_limit: 5, used: 0, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);
  }
  // An account still at the gate: signed in, waiting for approval.
  if (name === 'get_gate') {
    return ok([{ state: 'pending', rules_version_due: null, ui_language: 'en', purge_at: null }]);
  }
  return ok([]);
});
const mockInvoke = jest.fn(
  async (_name: string, _body: Record<string, unknown>): Promise<Result<unknown>> =>
    ok({ reference: '7KQ-4M2' }),
);
const mockClient = {
  rpc: mockRpc,
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockAccount ? { user: { id: mockAccount } } : null },
    }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
} as unknown as Client;
jest.mock('@/session', () => ({
  getClient: () => mockClient,
  getProviderAdapter: () => null,
}));

const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
let mockIds = 0;
jest.mock('expo-crypto', () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
}));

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
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      index: stub('start'),
      'sign-in': require('../app/(gate)/sign-in').default,
      'feedback/index': stub('choose'),
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': require('../app/feedback/review').default,
      'feedback/sent': require('../app/feedback/sent').default,
      'feedback/history': require('../app/feedback/history').default,
    },
    { initialUrl: '/sign-in' },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

const link = (name = LINK) => screen.findByRole('button', { name });
/** Lets every read the screen started land. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
// The router's test renderer runs fake timers: let a held read go without one.
const release = (late: Deferred<void>) =>
  act(async () => {
    void late.resolve();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
/** Waits for the settings read to land, then expects no link. */
async function expectNoLink() {
  await screen.findByRole('button', { name: 'Continue with email' });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_settings', {}));
  await settle();
  expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  expect(screen.queryByRole('button', { name: SAVED })).toBeNull();
}
const store = () => createFeedbackStore(mockStorage);

beforeEach(() => {
  mockAccount = null;
  mockSettings = settingsRow();
  mockSettingsGate = null;
  mockRpc.mockClear();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => ok({ reference: '7KQ-4M2' }));
  mockData.clear();
  dropHeldFeedback();
});

describe('the link on the sign-in screen', () => {
  test('rendering it makes no device id: only opening the flow does', async () => {
    await open();
    await link();
    await settle();
    // First in the file: the device id is read once per storage, then kept in memory.
    expect([...mockData.keys()]).toEqual([]);
    await fireEvent.press(await link());
    await screen.findByLabelText('What happened?');
    await waitFor(() => expect(mockData.has(DEVICE_ID_KEY)).toBe(true));
  });

  test('opens the problem form with "Signing in" chosen, and no screenshots', async () => {
    await open();
    await fireEvent.press(await link());
    expect(await screen.findByLabelText('What happened?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Where in the app? (optional), Signing in' }));
    await settle();
    // Visitors can't attach screenshots, even with screenshots on (US-FB-04).
    expect(screen.queryByText('Screenshots')).toBeNull();
  });

  test('is a button with its name, as the screen is checked for', async () => {
    await open();
    await link();
    expectAccessible(screen.toJSON() as never);
  });

  test('hidden while feedback is off', async () => {
    mockSettings = settingsRow(false, true);
    await open();
    await expectNoLink();
  });

  test('hidden while signed-out feedback is off', async () => {
    mockSettings = settingsRow(true, false);
    await open();
    await expectNoLink();
  });

  test('hidden until the settings are read; a read that failed shows it, as on error screens', async () => {
    const late = deferred<void>();
    mockSettingsGate = late.promise;
    mockSettings = err('network');
    await open();
    await screen.findByRole('button', { name: 'Continue with email' });
    await settle();
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
    await release(late);
    expect(await link()).toBeTruthy();
  });

  test('a settings read that lands after the screen closed changes nothing', async () => {
    const late = deferred<void>();
    mockSettingsGate = late.promise;
    await open();
    await screen.findByRole('button', { name: 'Continue with email' });
    await act(async () => screen.unmount());
    await release(late);
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  });
});

describe('a visitor sends', () => {
  /** The link, a problem written, then Check: Review. */
  async function toReview(text = 'The code never comes') {
    await open();
    await fireEvent.press(await link());
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), text);
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    return screen.findByRole('button', { name: 'Send to the team' });
  }

  test('with an address for a reply; Sent goes back to sign-in, with no history', async () => {
    const send = await toReview();
    expect(screen.getByText('App version')).toBeTruthy();
    expect(screen.queryByText('Member code')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Email for a reply (optional)'), 'sam@x.org');
    await fireEvent.press(send);
    expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
    expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({
      signed_in: false,
      area: 'sign_in',
      reply_email: 'sam@x.org',
      device_id: expect.stringMatching(/^00000000-/),
      screenshots: [],
    });
    expect(screen.getByText('7KQ-4M2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'See your feedback' })).toBeNull();
    // The phone keeps only the reference: no text, no address.
    expect(mockData.get(feedbackItemsKey(null))).not.toContain('sam@x.org');
    expect(mockData.get(feedbackItemsKey(null))).not.toContain('The code never comes');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to sign-in' }));
    expect(await screen.findByText('start stand-in')).toBeTruthy();
  });

  test('the address survives Edit and a second Check', async () => {
    await toReview();
    await fireEvent.changeText(screen.getByLabelText('Email for a reply (optional)'), 'sam@x.org');
    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Check before sending' }));
    await screen.findByRole('button', { name: 'Send to the team' });
    expect(screen.getByLabelText('Email for a reply (optional)').props.value).toBe('sam@x.org');
  });

  test('offline: kept on the phone, then offered again from the same link and sent', async () => {
    mockInvoke.mockResolvedValueOnce(err('network'));
    await fireEvent.press(await toReview());
    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'See your feedback' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Okay' }));
    expect(await screen.findByText('start stand-in')).toBeTruthy();
    expect(await store().list(null)).toEqual([
      expect.objectContaining({ state: 'waiting', text: 'The code never comes' }),
    ]);

    await open();
    await fireEvent.press(await link(SAVED));
    expect(await screen.findByDisplayValue('The code never comes')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
    expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
    // The same item: one waiting item became one sent item.
    expect(await store().list(null)).toEqual([
      expect.objectContaining({ state: 'sent', reference: '7KQ-4M2' }),
    ]);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to sign-in' }));
    await open();
    expect(await link()).toBeTruthy();
  });

  test('Cancel, Keep it: back on sign-in, the link now offers the kept item', async () => {
    await open();
    await fireEvent.press(await link());
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Later');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Keep it' }));
    // Read again as the screen comes back into view.
    await fireEvent.press(await link(SAVED));
    expect(await screen.findByDisplayValue('Later')).toBeTruthy();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('a saved item can be discarded from the form it opens in', async () => {
    const item = newFeedback({ kind: 'problem', text: 'Kept for later' }, () => `id-${++mockIds}`);
    await store().save(feedbackOwner(null), item, 'later');
    await open();
    await fireEvent.press(await link(SAVED));
    await screen.findByDisplayValue('Kept for later');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(async () => expect(await store().list(null)).toEqual([]));
  });

  test('a visitor has no history: its route goes back to Choose', async () => {
    await open();
    await link();
    await act(() => router.push('/feedback/history'));
    expect(await screen.findByText('choose stand-in')).toBeTruthy();
  });
});

// Decision 16: an account at the gate with a session is treated as a member.
test('with a session (an account at the gate), the link opens the member flow', async () => {
  mockAccount = 'a1';
  const saved = newFeedback({ kind: 'problem', text: "A visitor's" }, () => `id-${++mockIds}`);
  await store().save(feedbackOwner(null), saved, 'later');
  await open();
  // A visitor's saved item is not offered to an account.
  await fireEvent.press(await link());
  expect(await screen.findByLabelText('What happened?')).toBeTruthy();
  expect(screen.queryByDisplayValue("A visitor's")).toBeNull();
  await settle();
  // Not active: no screenshots (US-FB-04).
  expect(screen.queryByText('Screenshots')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Stuck on approval');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  await screen.findByRole('button', { name: 'Send to the team' });
  expect(screen.getByRole('switch', { name: 'Let the team email me' })).toBeTruthy();
  expect(screen.queryByLabelText('Email for a reply (optional)')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
  await screen.findByRole('header', { name: 'Thanks. The team has it.' });
  expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({
    signed_in: true,
    device_id: null,
    reply_email: null,
  });
  expect(mockData.has(DEVICE_ID_KEY)).toBe(false);
});
