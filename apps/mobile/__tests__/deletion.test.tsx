import { ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

const mockRpc = jest.fn(async (name: string) => {
  if (name === 'get_gate') {
    return ok([
      {
        state: 'deletion_pending',
        rules_version_due: null,
        ui_language: 'en',
        purge_at: '2027-01-01T12:00:00+00:00',
      },
    ]);
  }
  return ok('active');
});
const mockClient = { rpc: mockRpc } as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));
const mockSignOut = jest.fn(async (..._args: unknown[]) => ok(null));
jest.mock('@/signOut', () => ({ signOutOfApp: (...args: unknown[]) => mockSignOut(...args) }));
const mockRefresh = jest.fn(async () => undefined);
jest.mock('@/gate/appGate', () => ({ appGate: { refresh: () => mockRefresh() } }));

async function open() {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    { '(gate)/deletion': require('../app/(gate)/deletion').default },
    { initialUrl: '/deletion' },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

beforeEach(() => {
  mockRpc.mockClear();
  mockSignOut.mockClear();
  mockRefresh.mockClear();
});

test('the pending deletion screen has its title, and a cancel reads the gate again', async () => {
  await open();
  expect(await screen.findByRole('header', { name: 'Your account is being deleted' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel the deletion' }));
  expect(mockRpc).toHaveBeenCalledWith('cancel_deletion', {});
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
  expectAccessible(screen.toJSON() as never);
});

test('Sign out there signs out on this phone only', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(mockSignOut).toHaveBeenCalledWith(mockClient);
});
