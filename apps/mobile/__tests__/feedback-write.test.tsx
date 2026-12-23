import {
  createFeedbackStore,
  dropHeldFeedback,
  feedbackItemsKey,
  heldFeedback,
  holdFeedback,
  newFeedback,
} from '@kv/feedback';
import { ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { PortalHost } from '@kv/ui/native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Image, Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

// A signed-in member; the settings read gives the server's limit. The gate
// read is empty (no access state) unless a test sets one.
let mockGate: Record<string, unknown>[] = [];
let mockShotsOn = true;
const mockRpc = jest.fn(async (name: string) =>
  name === 'get_gate'
    ? ok(mockGate)
    : name === 'feedback_settings'
      ? ok([
          {
            enabled: true,
            visitor_enabled: true,
            attach_member_code: true,
            screenshots_enabled: mockShotsOn,
            max_text_chars: 2000,
            max_screenshots: 2,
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
let mockPicked: string[] = [];
jest.mock('@kv/media/native', () => ({
  pickPhoto: jest.fn(async () => ({ ok: true, value: mockPicked.shift() ?? null })),
  uploadFromDevice: jest.fn(),
}));
const active = [{ state: 'active', rules_version_due: null, ui_language: 'en' }];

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
      'feedback/screenshot': require('../app/feedback/screenshot').default,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

beforeEach(() => {
  mockGate = [];
  mockShotsOn = true;
  mockPicked = [];
  jest.spyOn(Image, 'getSize').mockImplementation((_uri, done) => done(1080, 2400));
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

describe('screenshots', () => {
  test('an active member adds screenshots up to the most, checks one, and Review gets them', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg', 'file:///b.jpg'];
    await open('/feedback/write?kind=problem');
    expect(await screen.findByText('Only if it helps show the problem.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    // Two is the most here: Add is gone.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull(),
    );
    expect(screen.getByText('Tap a screenshot to check it or cover private details.')).toBeTruthy();
    expectAccessible(screen.toJSON() as never);

    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(
      screen.getByRole('button', { name: 'Screenshot 1, check it or cover private details' }),
    );
    expect(await screen.findByRole('header', { name: 'Check your screenshot' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));

    // Back on the form, with what was written and the other screenshot.
    expect(await screen.findByDisplayValue('Blank feed')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Screenshot 2, check it or cover private details' }),
      ).toBeNull(),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    expect(await screen.findByText('review stand-in')).toBeTruthy();
    expect(heldFeedback('a1')).toMatchObject({
      text: 'Blank feed',
      screenshots: [{ uri: 'file:///b.jpg' }],
    });
    // Nothing is uploaded or sent before the press on Review.
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('Done on the check screen keeps the screenshot as it was', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg'];
    await open('/feedback/write?kind=idea');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Screenshot 1, check it or cover private details',
      }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Done' }));
    expect(
      await screen.findByRole('button', {
        name: 'Screenshot 1, check it or cover private details',
      }),
    ).toBeTruthy();
  });

  test.each([
    [
      'an account at the gate',
      [{ state: 'pending_rules', rules_version_due: 1, ui_language: 'en' }],
      true,
    ],
    [
      'a suspended account',
      [{ state: 'suspended', rules_version_due: null, ui_language: 'en' }],
      true,
    ],
    ['an active member, with screenshots off', active, false],
  ])('%s gets the form without the Screenshots block', async (_who, gate, on) => {
    mockGate = gate;
    mockShotsOn = on;
    await open('/feedback/write?kind=problem');
    expect(await screen.findByLabelText('What happened?')).toBeTruthy();
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_gate', {}));
    expect(screen.queryByText('Screenshots')).toBeNull();
  });

  test('an account that may not attach still sees the screenshots on its item, to remove them', async () => {
    mockGate = [{ state: 'pending_rules', rules_version_due: 1, ui_language: 'en' }];
    holdFeedback(
      'a1',
      newFeedback(
        { kind: 'problem', text: 'Blank feed', screenshots: [{ uri: 'file:///a.jpg' }] },
        () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
      ),
    );
    await open('/feedback/write?kind=problem');
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_gate', {}));
    const thumb = await screen.findByRole('button', {
      name: 'Screenshot 1, check it or cover private details',
    });
    expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull();
    await fireEvent.press(thumb);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Screenshots')).toBeNull());
    expect(heldFeedback('a1')?.screenshots).toEqual([]);
  });

  test('the check screen with nothing held goes back to the start', async () => {
    await open('/feedback/screenshot?n=0');
    expect(
      await screen.findByRole('button', {
        name: "Something isn't working, A crash, an error, or a screen that looks wrong",
      }),
    ).toBeTruthy();
  });
});
