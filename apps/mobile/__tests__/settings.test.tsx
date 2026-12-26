import { createFeedbackStore, feedbackOwner, newFeedback } from '@kv/feedback';
import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { clearAvatarCache } from '@/media/avatars';

let mockBlocked: { actor_id: string; kind: string; name: string; blocked_at: string }[] = [];
let mockMuted: { actor_id: string; kind: string; name: string; muted_at: string }[] = [];
let mockRoles: string[] = [];
let mockFeedbackOn = true;
// Codes the next calls of an RPC fail with, one per call.
let mockFail: Record<string, string[]> = {};
const mockRpc = jest.fn(async (name: string) => {
  const fail = mockFail[name]?.shift();
  if (fail) return err(fail);
  if (name === 'get_my_roles') return ok(mockRoles);
  if (name === 'get_preferences') return ok([]);
  if (name === 'get_message_policy') return ok('everyone');
  if (name === 'my_blocked') return ok(mockBlocked);
  if (name === 'my_muted') return ok(mockMuted);
  if (name === 'unblock' || name === 'unmute') return ok(null);
  if (name === 'request_deletion') return ok('2027-01-01T12:00:00+00:00');
  if (name === 'feedback_settings') {
    return ok([
      {
        enabled: mockFeedbackOn,
        visitor_enabled: true,
        attach_member_code: true,
        screenshots_enabled: true,
        max_text_chars: 2000,
        max_screenshots: 2,
        crash_exception: true,
      },
    ]);
  }
  if (name === 'get_rules') {
    return ok([{ version: 3, body: 'Be kind to each other.', body_lang: 'en', accepted: true }]);
  }
  return err('not_found');
});
const mockClient = {
  rpc: mockRpc,
  view: async () => ok([]),
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'a1' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
} as unknown as Client;

const mockSetScheme = jest.fn();
jest.mock('react-native/Libraries/Utilities/Appearance', () => ({
  ...jest.requireActual('react-native/Libraries/Utilities/Appearance'),
  setColorScheme: (scheme: string) => mockSetScheme(scheme),
}));
jest.mock('@/session', () => ({ getClient: () => mockClient }));
const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
const mockSignOut = jest.fn(async (_client: unknown, _scope?: string) => ok(null));
jest.mock('@/signOut', () => ({
  signOutOfApp: (...args: [unknown, string?]) => mockSignOut(...args),
}));
const mockRefresh = jest.fn(async () => undefined);
jest.mock('@/gate/appGate', () => ({ appGate: { refresh: () => mockRefresh() } }));

beforeEach(() => {
  mockBlocked = [];
  mockMuted = [];
  mockRoles = [];
  mockFeedbackOn = true;
  mockData.clear();
  mockFail = {};
  mockRpc.mockClear();
  mockSignOut.mockClear();
  mockRefresh.mockClear();
  clearAvatarCache();
});

async function open(url = '/settings') {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: () => <Stack screenOptions={{ headerShown: false }} />,
      '(app)/settings': require('../app/(app)/settings').default,
      '(app)/community-rules': require('../app/(app)/community-rules').default,
      '(app)/delete-account': require('../app/(app)/delete-account').default,
      '(app)/edit-profile': () => <Text>Edit profile screen</Text>,
      'feedback/index': () => <Text>Choose screen</Text>,
      'feedback/history': () => <Text>History screen</Text>,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

test('Settings holds every preference, in sections', async () => {
  await open();
  for (const name of [
    'Account',
    'App language',
    'Light or dark',
    'Privacy and safety',
    'Who can message you',
    'Blocked',
    'People you mute',
    'Notifications',
    'Notify me about',
    'Help and feedback',
  ]) {
    expect(await screen.findByRole('header', { name })).toBeTruthy();
  }
  // Help and feedback comes right after Account, as the design has it.
  const headers = screen.getAllByRole('header');
  const at = (name: string) => headers.indexOf(screen.getByRole('header', { name }));
  expect(at('Help and feedback')).toBe(at('Account') + 1);
  expect(at('App language')).toBe(at('Help and feedback') + 1);
  for (const name of ['Edit profile', 'Community rules', 'English', 'Sign out', 'Delete account']) {
    expect(screen.getByRole(name === 'English' ? 'radio' : 'button', { name })).toBeTruthy();
  }
  expect(screen.getByTestId('message-policy-following')).toBeTruthy();
  expect(await screen.findByText("You haven't blocked anyone")).toBeTruthy();
  expect(await screen.findByText("You haven't muted anyone")).toBeTruthy();
  expect(unlabeledControls(screen.toJSON())).toEqual([]);
  expect(smallTouchTargets(screen.toJSON())).toEqual([]);
});

test('Light or dark: one of three, Match my phone at first, and a tap changes the app', async () => {
  await open();
  const checked = () =>
    ['Match my phone', 'Light', 'Dark'].filter(
      (name) => screen.getByRole('radio', { name }).props.accessibilityState?.checked,
    );
  expect(checked()).toEqual(['Match my phone']);
  await fireEvent.press(screen.getByRole('radio', { name: 'Dark' }));
  expect(checked()).toEqual(['Dark']);
  expect(mockSetScheme).toHaveBeenLastCalledWith('dark');
  await fireEvent.press(screen.getByRole('radio', { name: 'Match my phone' }));
  expect(checked()).toEqual(['Match my phone']);
  expect(mockSetScheme).toHaveBeenLastCalledWith('auto');
});

test('the blocked list shows whom I block, and Unblock removes them', async () => {
  mockBlocked = [
    { actor_id: 'x1', kind: 'member', name: 'Rémi Fontenot', blocked_at: '2026-12-01T00:00:00Z' },
  ];
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Unblock Rémi Fontenot' }));
  expect(mockRpc).toHaveBeenCalledWith('unblock', { actor: 'x1' });
  expect(screen.queryByText('Rémi Fontenot')).toBeNull();
});

test('the blocked list failing to load shows an error, and Try again reads it again', async () => {
  mockFail = { my_blocked: ['network'] };
  mockBlocked = [
    { actor_id: 'x1', kind: 'member', name: 'Rémi Fontenot', blocked_at: '2026-12-01T00:00:00Z' },
  ];
  await open();
  expect(
    await screen.findByText('You seem to be offline. Check your connection and try again.'),
  ).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Rémi Fontenot')).toBeTruthy();
  expect(mockRpc.mock.calls.filter(([name]) => name === 'my_blocked')).toHaveLength(2);
});

test('Unblock failing says so and keeps the row', async () => {
  mockFail = { unblock: ['network'] };
  mockBlocked = [
    { actor_id: 'x1', kind: 'member', name: 'Rémi Fontenot', blocked_at: '2026-12-01T00:00:00Z' },
  ];
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Unblock Rémi Fontenot' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You seem to be offline. Check your connection and try again.',
  );
  expect(screen.getByText('Rémi Fontenot')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Unblock Rémi Fontenot' })).toBeTruthy();
});

test('the list of whom I mute shows them, and Unmute removes them', async () => {
  mockMuted = [
    { actor_id: 'x1', kind: 'member', name: 'Rémi Fontenot', muted_at: '2026-12-01T00:00:00Z' },
  ];
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Unmute Rémi Fontenot' }));
  expect(mockRpc).toHaveBeenCalledWith('unmute', { actor: 'x1' });
  expect(screen.queryByText('Rémi Fontenot')).toBeNull();
});

test('a member sees no staff section', async () => {
  await open();
  await screen.findByText("You haven't blocked anyone");
  expect(mockRpc).toHaveBeenCalledWith('get_my_roles', {});
  expect(screen.queryByRole('header', { name: 'Community staff' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review reports' })).toBeNull();
});

test('a moderator sees the staff section, without Admin', async () => {
  mockRoles = ['moderator'];
  await open();
  expect(await screen.findByRole('header', { name: 'Community staff' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Review reports' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Page claims' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Admin' })).toBeNull();
});

test('signing out asks first, then signs out on this phone', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }));
  expect(mockSignOut).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(mockSignOut).toHaveBeenCalledWith(mockClient);
});

test('Community rules opens the current rules to read', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Community rules' }));
  expect(await screen.findByText('Be kind to each other.')).toBeTruthy();
  // Read only: a member who already agreed is not asked again here.
  expect(screen.queryByRole('button', { name: 'I agree' })).toBeNull();
});

test('Delete account opens its own screen', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete account' }));
  expect(await screen.findByRole('header', { name: 'Delete account' })).toBeTruthy();
});

test('Delete my account asks for the deletion, then signs out on every phone', async () => {
  await open('/delete-account');
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete my account' }));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledWith(mockClient, 'global'));
  expect(mockRpc).toHaveBeenCalledWith('request_deletion', {});
  expect(mockRefresh).not.toHaveBeenCalled();
});

test('if this phone cannot sign out, the gate is read again and shows the pending deletion', async () => {
  mockSignOut.mockResolvedValueOnce(err('network'));
  await open('/delete-account');
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete my account' }));
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
});

test('Keep my account goes back to Settings', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete account' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Keep my account' }));
  expect(await screen.findByRole('header', { name: 'Settings' })).toBeTruthy();
  expect(mockRpc).not.toHaveBeenCalledWith('request_deletion', {});
});

describe('Help and feedback', () => {
  let n = 0;
  const waitingItem = async (account: string) =>
    createFeedbackStore(mockStorage).save(
      feedbackOwner(account),
      newFeedback({ kind: 'problem', text: 'The feed is blank' }, () => `id-${++n}`),
      'offline',
    );

  test('Send feedback opens Choose, and Your feedback opens the list', async () => {
    await open();
    await fireEvent.press(
      await screen.findByRole('button', {
        name: "Send feedback, Something isn't working, or an idea",
      }),
    );
    expect(await screen.findByText('Choose screen')).toBeTruthy();
    await act(() => router.back());
    await fireEvent.press(await screen.findByRole('button', { name: 'Your feedback' }));
    expect(await screen.findByText('History screen')).toBeTruthy();
  });

  test("Your feedback shows what waits on this phone for this account, and no one else's", async () => {
    await waitingItem('a1');
    await waitingItem('a1');
    await waitingItem('a2');
    await open();
    expect(
      await screen.findByRole('button', { name: 'Your feedback, 2 waiting to send' }),
    ).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
  });

  test('the count is read again when Settings comes back into view', async () => {
    await waitingItem('a1');
    await open();
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Your feedback, 1 waiting to send' }),
    );
    await screen.findByText('History screen');
    await waitingItem('a1');
    await act(() => router.back());
    expect(
      await screen.findByRole('button', { name: 'Your feedback, 2 waiting to send' }),
    ).toBeTruthy();
  });

  test('with feedback turned off, Send feedback says it is not available', async () => {
    mockFeedbackOn = false;
    await open();
    expect(
      await screen.findByRole('button', { name: 'Send feedback, Not available right now' }),
    ).toBeDisabled();
  });
});
