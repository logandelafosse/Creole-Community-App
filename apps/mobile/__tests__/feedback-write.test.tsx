import {
  createFeedbackStore,
  dropHeldFeedback,
  feedbackItemsKey,
  heldFeedback,
} from '@kv/feedback';
import { ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { PortalHost } from '@kv/ui/native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

// A signed-in member; the settings read gives the server's limit.
const mockRpc = jest.fn(async (name: string) =>
  name === 'feedback_settings'
    ? ok([
        {
          enabled: true,
          visitor_enabled: true,
          attach_member_code: true,
          screenshots_enabled: true,
          max_text_chars: 2000,
          max_screenshots: 3,
          crash_exception: true,
        },
      ])
    : ok([]),
);
const mockInvoke = jest.fn();
const mockClient = {
  rpc: mockRpc,
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'a1' } } } }),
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

// The root layout's stack and portal, without its start-up work.
function Root() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}

function Review() {
  return <Text>review stand-in</Text>;
}

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      'feedback/index': require('../app/feedback/index').default,
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': Review,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

beforeEach(() => {
  mockData.clear();
  mockInvoke.mockClear();
  dropHeldFeedback();
});

test('Choose opens the form for the kind, which hands its item to Review without sending', async () => {
  await open('/feedback');
  expectAccessible(screen.toJSON() as never);
  await fireEvent.press(
    await screen.findByRole('button', {
      name: "Something isn't working, A crash, an error, or a screen that looks wrong",
    }),
  );
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  expect(await screen.findByText('review stand-in')).toBeTruthy();
  expect(heldFeedback('a1')).toMatchObject({
    kind: 'problem',
    text: 'Blank feed',
    state: 'waiting',
  });
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(mockData.size).toBe(0);
});

test('an idea opens by its param', async () => {
  await open('/feedback/write?kind=idea');
  expect(await screen.findByLabelText("What's your idea?")).toBeTruthy();
});

test('Cancel, then Keep it, saves the item as waiting for later on this phone', async () => {
  await open('/feedback/write?kind=problem');
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
  await waitFor(async () =>
    expect(await createFeedbackStore(mockStorage).list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', savedWhy: 'later', text: 'Blank feed' }),
    ]),
  );
  expect(mockData.has(feedbackItemsKey('a1'))).toBe(true);
  expect(mockInvoke).not.toHaveBeenCalled();
});
