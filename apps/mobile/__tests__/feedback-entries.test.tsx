import { heldFeedback, holdFeedback, newFeedback } from '@kv/feedback';
import { err, ok, type Client } from '@kv/kernel';
import { ErrorState, PortalHost } from '@kv/ui/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

// A signed-in member past the gate (or a visitor on an open screen).
let mockDecision: { kind: string } = { kind: 'app' };
jest.mock('@/gate/appGate', () => ({
  appGate: { clearResume: jest.fn(), rememberResume: jest.fn(), refresh: jest.fn() },
  useGateDecision: () => mockDecision,
}));
jest.mock('@/push', () => ({ PushSetup: () => null }));
jest.mock('@/feedback/ask', () => ({ AskToSendFeedback: () => null }));

let mockEnabled = true;
let mockUsed: number | 'fail' = 0;
// While set, the quota read waits for it.
let mockQuotaGate: Promise<void> | null = null;
const mockRpc = jest.fn(async (name: string) => {
  if (name === 'feedback_quota') {
    if (mockQuotaGate) await mockQuotaGate;
    return mockUsed === 'fail'
      ? err('network')
      : ok([{ daily_limit: 5, used: mockUsed, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);
  }
  if (name === 'feedback_settings') {
    return ok([
      {
        enabled: mockEnabled,
        visitor_enabled: true,
        attach_member_code: true,
        screenshots_enabled: false,
        max_text_chars: 2000,
        max_screenshots: 0,
        crash_exception: true,
      },
    ]);
  }
  return ok([]);
});
const mockClient = {
  rpc: mockRpc,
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

/* eslint-disable import/first -- the layout loads after the mocks above */
import AppLayout from '../app/(app)/_layout';
/* eslint-enable import/first */

function Root() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}

function Failed() {
  return (
    <ErrorState
      title="This screen didn't load"
      body="Check your connection, then try again."
      retryLabel="Try again"
      onRetry={() => undefined}
    />
  );
}

// Two error states on one screen, and a section's own (inline) one.
function FailedTwice() {
  return (
    <>
      <Failed />
      <Failed />
      <ErrorState
        title="A section failed"
        retryLabel="Try the section again"
        onRetry={() => undefined}
        inline
      />
    </>
  );
}

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      '(app)/_layout': AppLayout,
      '(app)/event/[id]': Failed,
      '(app)/post/[id]': Failed,
      '(app)/news': FailedTwice,
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': () => <Text>review stand-in</Text>,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

const tell = () => screen.findByRole('button', { name: 'Tell the team what happened' });

/** Waits for the settings and quota reads to land, then expects no second action. */
async function expectNoAction() {
  await screen.findByRole('button', { name: 'Try again' });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_quota', {}));
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'Tell the team what happened' })).toBeNull();
}

beforeEach(() => {
  mockDecision = { kind: 'app' };
  mockEnabled = true;
  mockUsed = 0;
  mockQuotaGate = null;
  mockRpc.mockClear();
  mockData.clear();
});

test('an error screen offers to tell the team, with where in the app set from the screen', async () => {
  // A problem held for Review from another part of the app: the screen's part wins.
  holdFeedback(
    'a1',
    newFeedback({ kind: 'problem', text: 'An older problem', area: 'messages' }, () => 'x'),
  );
  await open('/event/e1');
  const button = await tell();
  expectAccessible(screen.toJSON() as never);
  await fireEvent.press(button);
  expect(await screen.findByRole('header', { name: "Something isn't working" })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Where in the app? (optional), Events' })).toBeTruthy();
  // A new item: what was held before is not brought back.
  expect(screen.getByLabelText('What happened?').props.value).toBe('');
  expect(heldFeedback('a1')).toBeNull();
  // Nothing hidden goes with it: the path is not on the form or in what Review gets.
  expect(screen.queryByText(/event\/e1/)).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('What happened?'), 'The event did not load');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  await screen.findByText('review stand-in');
  const held = heldFeedback('a1');
  expect(held).toMatchObject({ kind: 'problem', text: 'The event did not load', area: 'events' });
  // Only what the member wrote and the part: no route path, id or error code.
  expect(JSON.stringify(held)).not.toMatch(/event\/|e1"|network|didn't load/);
});

test('a screen that belongs to no known part leaves where in the app unset', async () => {
  await open('/post/p1');
  await fireEvent.press(await tell());
  expect(
    await screen.findByRole('button', {
      name: 'Where in the app? (optional), Choose a part of the app',
    }),
  ).toBeTruthy();
});

test('with feedback turned off there is no second action', async () => {
  mockEnabled = false;
  await open('/event/e1');
  await expectNoAction();
});

test("at today's limit there is no second action", async () => {
  mockUsed = 5;
  await open('/event/e1');
  await expectNoAction();
});

test('a quota that cannot be read still offers it, as Choose does', async () => {
  mockUsed = 'fail';
  await open('/event/e1');
  expect(await tell()).toBeTruthy();
});

test('a visitor on an open screen gets no second action', async () => {
  mockDecision = { kind: 'open' };
  await open('/post/p1');
  await screen.findByRole('button', { name: 'Try again' });
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'Tell the team what happened' })).toBeNull();
});

test('every error state on a screen shares one read of the settings and the quota', async () => {
  await open('/news');
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Tell the team what happened' })).toHaveLength(2),
  );
  expect(mockRpc.mock.calls.filter(([name]) => name === 'feedback_settings')).toHaveLength(1);
  expect(mockRpc.mock.calls.filter(([name]) => name === 'feedback_quota')).toHaveLength(1);
});

test("a section's own error state (inline) has no second action", async () => {
  await open('/news');
  await screen.findByRole('button', { name: 'Try the section again' });
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Tell the team what happened' })).toHaveLength(2),
  );
});

test('hidden while the quota is read; a read that fails then offers it', async () => {
  let release = () => undefined as void;
  mockQuotaGate = new Promise<void>((r) => (release = r));
  mockUsed = 'fail';
  await open('/event/e1');
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_quota', {}));
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'Tell the team what happened' })).toBeNull();
  await act(async () => release());
  expect(await tell()).toBeTruthy();
});

test('at the limit it never shows, not even while the quota is read', async () => {
  let release = () => undefined as void;
  mockQuotaGate = new Promise<void>((r) => (release = r));
  mockUsed = 5;
  await open('/event/e1');
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_quota', {}));
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'Tell the team what happened' })).toBeNull();
  await act(async () => release());
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'Tell the team what happened' })).toBeNull();
});
