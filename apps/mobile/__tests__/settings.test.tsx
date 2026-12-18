import { err, ok, type Client } from '@kv/kernel';
import { fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { clearAvatarCache } from '@/media/avatars';

let mockBlocked: { actor_id: string; kind: string; name: string; blocked_at: string }[] = [];
let mockRoles: string[] = [];
// Codes the next calls of an RPC fail with, one per call.
let mockFail: Record<string, string[]> = {};
const mockRpc = jest.fn(async (name: string) => {
  const fail = mockFail[name]?.shift();
  if (fail) return err(fail);
  if (name === 'get_my_roles') return ok(mockRoles);
  if (name === 'get_preferences') return ok([]);
  if (name === 'get_message_policy') return ok('everyone');
  if (name === 'my_blocked') return ok(mockBlocked);
  if (name === 'unblock') return ok(null);
  if (name === 'get_rules') {
    return ok([{ version: 3, body: 'Be kind to each other.', body_lang: 'en', accepted: true }]);
  }
  return err('not_found');
});
const mockClient = { rpc: mockRpc, view: async () => ok([]) } as unknown as Client;

jest.mock('@/session', () => ({ getClient: () => mockClient }));
const mockSignOut = jest.fn(async (_client: unknown) => ok(null));
jest.mock('@/signOut', () => ({ signOutOfApp: (client: unknown) => mockSignOut(client) }));

beforeEach(() => {
  mockBlocked = [];
  mockRoles = [];
  mockFail = {};
  mockRpc.mockClear();
  mockSignOut.mockClear();
  clearAvatarCache();
});

async function open(url = '/settings') {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      '(app)/settings': require('../app/(app)/settings').default,
      '(app)/community-rules': require('../app/(app)/community-rules').default,
      '(app)/delete-account': require('../app/(app)/delete-account').default,
      '(app)/edit-profile': () => <Text>Edit profile screen</Text>,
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
    'Privacy and safety',
    'Who can message you',
    'Blocked',
    'Notifications',
    'Notify me about',
  ]) {
    expect(await screen.findByRole('header', { name })).toBeTruthy();
  }
  for (const name of ['Edit profile', 'Community rules', 'English', 'Sign out', 'Delete account']) {
    expect(screen.getByRole(name === 'English' ? 'radio' : 'button', { name })).toBeTruthy();
  }
  expect(screen.getByTestId('message-policy-following')).toBeTruthy();
  expect(await screen.findByText("You haven't blocked anyone")).toBeTruthy();
  expect(unlabeledControls(screen.toJSON())).toEqual([]);
  expect(smallTouchTargets(screen.toJSON())).toEqual([]);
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
