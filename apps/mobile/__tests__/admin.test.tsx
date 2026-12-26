import { err, ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

let mockRoles: string[] = [];
/** Reads of the roles that fail before one works. */
let mockRoleFailures = 0;

const mockClient = {
  rpc: async (name: string) => {
    if (name === 'get_my_roles') return mockRoleFailures-- > 0 ? err('network') : ok(mockRoles);
    if (name === 'get_signup_mode') return ok('approval');
    if (name === 'list_invite_codes') return ok([]);
    if (name === 'get_invite_default_days') return ok(14);
    if (name === 'list_pending_accounts') return ok([]);
    if (name === 'list_staff') return ok([]);
    if (name === 'list_actions') return ok([]);
    if (name === 'list_word_filter') return ok([]);
    if (name === 'get_rules')
      return ok([{ version: 2, body: 'Be kind.', body_lang: 'en', accepted: true }]);
    if (name === 'publish_rules') return ok(3);
    if (name === 'get_preferences') return ok([]);
    if (name === 'get_message_policy') return ok('everyone');
    return err('not_found');
  },
  view: async () => ok([]),
  // Settings' feedback rows read the account and this phone's list.
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'a1' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
} as unknown as Client;

jest.mock('@/session', () => ({ getClient: () => mockClient }));
const mockStorage = {
  getItem: async () => null,
  setItem: async () => undefined,
  removeItem: async () => undefined,
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
const mockRefresh = jest.fn(async () => undefined);
jest.mock('@/gate/appGate', () => ({ appGate: { refresh: mockRefresh } }));

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      '(app)/admin/_layout': require('../app/(app)/admin/_layout').default,
      '(app)/admin/index': require('../app/(app)/admin/index').default,
      '(app)/admin/log': require('../app/(app)/admin/log').default,
      '(app)/admin/word-filter': require('../app/(app)/admin/word-filter').default,
      '(app)/admin/rules': require('../app/(app)/admin/rules').default,
      '(app)/settings': require('../app/(app)/settings').default,
      '(app)/moderation/_layout': require('../app/(app)/moderation/_layout').default,
      '(app)/moderation/claims': () => <Text>Claims</Text>,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

test('an admin opens the admin screen with its parts', async () => {
  mockRoles = ['admin'];
  await open('/admin');
  expect(await screen.findByRole('header', { name: 'Who can sign up' })).toBeTruthy();
  expect(screen.getByRole('header', { name: 'Invite codes' })).toBeTruthy();
  expect(screen.getByRole('header', { name: 'Waiting for approval' })).toBeTruthy();
  expect(await screen.findByText('No one is waiting.')).toBeTruthy();
  expect(screen.getByRole('header', { name: 'Moderators and admins' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Action log' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Word filter' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Community rules' })).toBeTruthy();
});

test('an admin opens the word filter', async () => {
  mockRoles = ['admin'];
  await open('/admin/word-filter');
  expect(await screen.findByRole('header', { name: 'Word filter' })).toBeTruthy();
  expect(await screen.findByText('No terms yet.')).toBeTruthy();
});

test('an admin publishes new rules, and the gate asks for them at once', async () => {
  mockRoles = ['admin'];
  await open('/admin/rules');
  expect(await screen.findByText('Current version: 2')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Rules in English'), 'Be kind and patient.');
  await fireEvent.press(screen.getByRole('button', { name: 'Publish as version 3' }));
  expect(mockRefresh).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, publish' }));
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('button', { name: 'Publish as version 3' })).toBeTruthy();
});

test.each(['/admin/word-filter', '/admin/rules'])('a moderator cannot open %s', async (url) => {
  mockRoles = ['moderator'];
  await open(url);
  expect(await screen.findByText('Only admins can open this screen.')).toBeTruthy();
  expect(screen.queryByText('No terms yet.')).toBeNull();
  expect(screen.queryByText('Current version: 2')).toBeNull();
});

test.each([
  ['/admin/word-filter', 'Admin', 'No terms yet.'],
  ['/moderation/claims', 'Moderation', 'Claims'],
])('%s says when the roles cannot be read, and Try again opens it', async (url, title, inside) => {
  mockRoles = ['admin'];
  mockRoleFailures = 1;
  await open(url);
  expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
  expect(screen.getByRole('header', { name: title })).toBeTruthy();
  expect(screen.queryByText(/can open this screen/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(inside)).toBeTruthy();
  expect(screen.queryByText(/You seem to be offline/)).toBeNull();
});

test('the Action log button opens the action log', async () => {
  mockRoles = ['admin'];
  await open('/admin');
  await fireEvent.press(await screen.findByRole('button', { name: 'Action log' }));
  await waitFor(() => expect(screen).toHavePathname('/admin/log'));
  expect(await screen.findByText('No actions match.')).toBeTruthy();
});

test('an admin opens the action log', async () => {
  mockRoles = ['admin'];
  await open('/admin/log');
  expect(await screen.findByRole('header', { name: 'Action log' })).toBeTruthy();
  expect(await screen.findByText('No actions match.')).toBeTruthy();
});

test('a moderator cannot open the action log', async () => {
  mockRoles = ['moderator'];
  await open('/admin/log');
  expect(await screen.findByText('Only admins can open this screen.')).toBeTruthy();
  expect(screen.queryByText('No actions match.')).toBeNull();
});

test.each([[['moderator']], [[]]])('roles %j cannot open the admin screen', async (roles) => {
  mockRoles = roles;
  await open('/admin');
  expect(await screen.findByText('Only admins can open this screen.')).toBeTruthy();
  expect(screen.queryByText('Who can sign up')).toBeNull();
});

test('Settings links to the admin screen for an admin', async () => {
  mockRoles = ['admin'];
  await open('/settings');
  expect(await screen.findByRole('button', { name: 'Admin' })).toBeTruthy();
});

test('Settings shows no admin or moderation link to a member', async () => {
  mockRoles = [];
  await open('/settings');
  expect(await screen.findByRole('header', { name: 'Notify me about' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Admin' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review reports' })).toBeNull();
});

test.each([[['moderator']], [['admin']]])(
  'Settings links to the moderation queue for %j',
  async (roles) => {
    mockRoles = roles;
    await open('/settings');
    expect(await screen.findByRole('button', { name: 'Review reports' })).toBeTruthy();
  },
);

test.each([
  [['moderator'], 'Claims'],
  [[], 'Only moderators and admins can open this screen.'],
])('roles %j opening a moderation route see %s', async (roles, shown) => {
  mockRoles = roles;
  await open('/moderation/claims');
  expect(await screen.findByText(shown)).toBeTruthy();
});
