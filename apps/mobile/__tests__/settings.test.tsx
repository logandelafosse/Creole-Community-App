import { err, ok, type Client } from '@kv/kernel';
import { fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { clearAvatarCache } from '@/media/avatars';

let mockBlocked: { actor_id: string; kind: string; name: string; blocked_at: string }[] = [];
const mockRpc = jest.fn(async (name: string) => {
  if (name === 'get_my_roles') return ok([]);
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
