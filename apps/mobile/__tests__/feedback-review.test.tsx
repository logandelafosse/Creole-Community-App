import {
  createFeedbackStore,
  dropHeldFeedback,
  feedbackItemsKey,
  heldFeedback,
  holdFeedback,
  newFeedback,
} from '@kv/feedback';
import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen, type RenderRouterResult } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

let mockAccount: string | null = 'a1';
const mockInvoke = jest.fn(
  async (_name: string, _body: Record<string, unknown>): Promise<unknown> =>
    ok({ reference: '7KQ-4M2' }),
);
const mockClient = {
  rpc: jest.fn(async () => ok([])),
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockAccount ? { user: { id: mockAccount } } : null },
    }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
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
const mockDecision = { kind: 'app' };
jest.mock('@/gate/appGate', () => ({ useGateDecision: () => mockDecision }));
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

let rendered: RenderRouterResult;

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  rendered = await renderRouter(
    {
      _layout: Root,
      'feedback/index': stub('choose'),
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': require('../app/feedback/review').default,
      'feedback/sent': require('../app/feedback/sent').default,
      'feedback/history': stub('history'),
      '(app)/settings': stub('settings'),
      'sign-in': stub('sign-in'),
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

const hold = (account: string | null) =>
  holdFeedback(
    account,
    newFeedback({ kind: 'problem', text: 'Blank feed' }, () => `id-${++mockIds}`),
  );

beforeEach(() => {
  mockAccount = 'a1';
  mockData.clear();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => ok({ reference: '7KQ-4M2' }));
  dropHeldFeedback();
});

/** The root stack's routes, by name (under the router's own __root route). */
const stack = () => (rendered.getRouterState()?.routes[0]?.state?.routes ?? []).map((r) => r.name);
const keys = () => mockInvoke.mock.calls.map((c) => c[1].idempotency_key);

/** Settings, then Choose and Write, as a member would open them; then Check. */
async function writeFromSettings(text = 'Blank feed') {
  await open('/settings');
  await act(() => router.push('/feedback'));
  await act(() => router.push({ pathname: '/feedback/write', params: { kind: 'problem' } }));
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), text);
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  return screen.findByRole('button', { name: 'Send to the team' });
}

test('Review sends nothing until the press, then shows Sent with the reference', async () => {
  hold('a1');
  await open('/feedback/review');
  const send = await screen.findByRole('button', { name: 'Send to the team' });
  await act(async () => undefined);
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(mockData.size).toBe(0);
  expectAccessible(screen.toJSON() as never);
  await fireEvent.press(send);
  expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
  expect(screen.getByText('7KQ-4M2')).toBeTruthy();
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  expect(mockData.get(feedbackItemsKey('a1'))).toContain('7KQ-4M2');
  expect(mockData.get(feedbackItemsKey('a1'))).not.toContain('Blank feed');
  await fireEvent.press(screen.getByRole('button', { name: 'Back to settings' }));
  expect(await screen.findByText('settings stand-in')).toBeTruthy();
});

test("another account's held item is not shown: Review starts again at Choose", async () => {
  hold('a2');
  await open('/feedback/review');
  expect(await screen.findByText('choose stand-in')).toBeTruthy();
  expect(mockInvoke).not.toHaveBeenCalled();
});

test('a visitor sends with the device id, and Sent goes back to the start', async () => {
  mockAccount = null;
  hold(null);
  await open('/feedback/review');
  expect(await screen.findByText('App version')).toBeTruthy();
  expect(screen.queryByText('Member code')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
  expect(await screen.findByRole('button', { name: 'Back to sign-in' })).toBeTruthy();
  expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({
    signed_in: false,
    device_id: expect.stringMatching(/^00000000-/),
  });
});

describe('after Sent, nothing of the sent item can come back', () => {
  test('Sent sits on Settings alone; Done leaves no way back to Write', async () => {
    await fireEvent.press(await writeFromSettings());
    expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
    expect(stack()).toEqual(['(app)/settings', 'feedback/sent']);
    expect(heldFeedback('a1')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to settings' }));
    expect(await screen.findByText('settings stand-in')).toBeTruthy();
    expect(screen).toHavePathname('/settings');
    expect(stack()).toEqual(['(app)/settings']);
    expect(router.canGoBack()).toBe(false);
  });

  test('Back from Sent goes to Settings, not to the form with the sent text', async () => {
    await fireEvent.press(await writeFromSettings());
    await screen.findByRole('header', { name: 'Thanks. The team has it.' });
    await act(() => router.back());
    expect(await screen.findByText('settings stand-in')).toBeTruthy();
    expect(screen.queryByDisplayValue('Blank feed')).toBeNull();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

describe('leaving a send that did not go through', () => {
  test('offline: Okay goes back to Settings alone, with the item saved', async () => {
    mockInvoke.mockResolvedValueOnce(err('network'));
    await fireEvent.press(await writeFromSettings());
    expect(await screen.findByText("You're offline")).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Okay' }));
    expect(await screen.findByText('settings stand-in')).toBeTruthy();
    expect(stack()).toEqual(['(app)/settings']);
    expect(heldFeedback('a1')).toBeNull();
    expect(mockData.get(feedbackItemsKey('a1'))).toContain('Blank feed');
  });

  test('offline: See your feedback opens the history over Settings', async () => {
    mockInvoke.mockResolvedValueOnce(err('network'));
    await fireEvent.press(await writeFromSettings());
    await fireEvent.press(await screen.findByRole('button', { name: 'See your feedback' }));
    expect(await screen.findByText('history stand-in')).toBeTruthy();
    expect(stack()).toEqual(['(app)/settings', 'feedback/history']);
  });

  test("didn't send: Save for later goes back to Settings", async () => {
    mockInvoke.mockResolvedValueOnce(err('timeout'));
    await fireEvent.press(await writeFromSettings());
    await fireEvent.press(await screen.findByRole('button', { name: 'Save for later' }));
    expect(await screen.findByText('settings stand-in')).toBeTruthy();
    await waitFor(() => expect(mockData.get(feedbackItemsKey('a1'))).toContain('"later"'));
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  test('signed out while sending: Sign in opens the sign-in screen', async () => {
    mockInvoke.mockResolvedValueOnce(err('unauthenticated'));
    await fireEvent.press(await writeFromSettings());
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('sign-in stand-in')).toBeTruthy();
    expect(mockData.get(feedbackItemsKey('a1'))).toContain('"session"');
  });
});

describe('Edit after a send that did not go through', () => {
  test('refused before admission: Edit, Check and Send again keep the key', async () => {
    mockInvoke.mockResolvedValueOnce(err('invalid'));
    await fireEvent.press(await writeFromSettings());
    expect(await screen.findByRole('alert')).toBeTruthy();
    // Edit goes back to Write, which reads the held item at the press.
    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed, again');
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
    await screen.findByRole('header', { name: 'Thanks. The team has it.' });
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    const [a, b] = keys();
    expect(a).toBe(b);
    expect(mockInvoke.mock.calls[1]?.[1]).toMatchObject({ text: 'Blank feed, again' });
  });

  test('Write reads the held item at the press, not as it opened', async () => {
    const opened = newFeedback({ kind: 'problem', text: 'Blank feed' }, () => `id-${++mockIds}`);
    holdFeedback('a1', opened);
    await open('/feedback/write?kind=problem');
    await screen.findByDisplayValue('Blank feed');
    // A send from Review got past admission while Write stayed open under it.
    holdFeedback('a1', { ...opened, admitted: true });
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    await screen.findByRole('button', { name: 'Send to the team' });
    expect(heldFeedback('a1')).toMatchObject({ id: opened.id, admitted: false });
    expect(heldFeedback('a1')?.key).not.toBe(opened.key);
  });

  test('Back, Cancel, Discard also removes the copy a failed send kept on the phone', async () => {
    mockInvoke.mockResolvedValueOnce(err('timeout'));
    await fireEvent.press(await writeFromSettings());
    expect(await screen.findByRole('alert')).toBeTruthy();
    const store = createFeedbackStore(mockStorage);
    expect(await store.list('a1')).toEqual([expect.objectContaining({ state: 'waiting' })]);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Cancel' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(async () => expect(await store.list('a1')).toEqual([]));
    expect(heldFeedback('a1')).toBeNull();
    expect(mockData.get(feedbackItemsKey('a1'))).not.toContain('Blank feed');
  });
});
