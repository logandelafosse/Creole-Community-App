import { dropHeldFeedback, feedbackItemsKey, holdFeedback, newFeedback } from '@kv/feedback';
import { ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

let mockAccount: string | null = 'a1';
const mockInvoke = jest.fn(async (_name: string, _body: unknown) => ok({ reference: '7KQ-4M2' }));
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

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      'feedback/index': stub('choose'),
      'feedback/review': require('../app/feedback/review').default,
      'feedback/sent': require('../app/feedback/sent').default,
      '(app)/settings': stub('settings'),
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
  mockInvoke.mockClear();
  dropHeldFeedback();
});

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
