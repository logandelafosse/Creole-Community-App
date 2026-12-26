// An account with a session can sign out at every gate step, and from the
// screen shown when its gate can't be read, so nobody is held there with the
// wrong address. Rendered through the real layouts and steps.
import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { createGateController, type GateController } from '@/gate/controller';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';
import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

let mockFake: ReturnType<typeof fakeAccountClient>;
jest.mock('@/session', () => ({
  getClient: () => mockFake.client,
  getProviderAdapter: () => null,
  getAgeSignalReader: () => async () => 'unknown',
}));
const mockSignOut = jest.fn(async (_client: Client) => {
  mockFake.setSignedIn(false);
  return ok(null);
});
jest.mock('@/signOut', () => ({ signOutOfApp: (client: Client) => mockSignOut(client) }));
jest.mock('@/push', () => ({ PushSetup: () => null }));

let mockGate: GateController;
jest.mock('@/gate/appGate', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  return {
    get appGate() {
      return mockGate;
    },
    useGateDecision: () =>
      useSyncExternalStore(mockGate.subscribe, mockGate.decision, mockGate.decision),
  };
});

/* eslint-disable import/first -- the layouts load after the mocks above */
import AppLayout from '../app/(app)/_layout';
import GateLayout from '../app/(gate)/_layout';
import Index from '../app/index';
/* eslint-enable import/first */

async function open(account: Parameters<typeof fakeAccountClient>[0], url = '/', lang = 'en') {
  mockFake = fakeAccountClient(account);
  const real = mockFake.client.rpc;
  const rpc = jest.spyOn(mockFake.client, 'rpc').mockImplementation(async (name, args) => {
    if (name === 'get_rules') {
      return ok([{ version: 1, body: 'Be kind.', body_lang: 'en', accepted: false }]) as never;
    }
    if (name === 'get_suggestions' || name === 'feedback_settings') return ok([]) as never;
    return real(name, args as never) as never;
  });
  mockGate = createGateController({
    client: mockFake.client,
    languageStore: memoryLanguageStore(lang).store,
  });
  mockGate.start();
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: () => <Slot />,
      index: Index,
      '(app)/_layout': AppLayout,
      '(app)/home': () => <Text>home screen</Text>,
      '(gate)/_layout': GateLayout,
      '(gate)/age': require('../app/(gate)/age').default,
      '(gate)/invite': require('../app/(gate)/invite').default,
      '(gate)/approval': require('../app/(gate)/approval').default,
      '(gate)/rules': require('../app/(gate)/rules').default,
      '(gate)/profile': require('../app/(gate)/profile').default,
      '(gate)/suggestions': require('../app/(gate)/suggestions').default,
      '(gate)/closed': require('../app/(gate)/closed').default,
      '(gate)/deletion': require('../app/(gate)/deletion').default,
      '(gate)/language': () => <Text>language screen</Text>,
      '(gate)/sign-in': () => <Text>sign-in screen</Text>,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
  return rpc;
}

async function signOut() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }));
  expect(mockSignOut).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('sign-out-confirm'));
  expect(mockSignOut).toHaveBeenCalledWith(mockFake.client);
}
async function signOutLeadsToSignIn() {
  await signOut();
  expect(await screen.findByText('sign-in screen')).toBeTruthy();
}

beforeEach(() => mockSignOut.mockClear());

test.each([
  ['age', { state: 'pending_age' }, '/age'],
  ['invite code', { state: 'pending_invite' }, '/invite'],
  ['approval', { state: 'pending_approval' }, '/approval'],
  ['rules', { state: 'pending_rules' }, '/rules'],
  ['new rules', { rulesVersionDue: 2 }, '/rules'],
  ['profile', { profileDone: false }, '/profile'],
  ['suggestions', { suggestionsDone: false }, '/suggestions'],
])('the %s step offers it', async (_name, account, path) => {
  await open(account);
  await waitFor(() => expect(screen).toHavePathname(path));
  await screen.findByRole('button', { name: 'Sign out' });
  expectAccessible(screen.toJSON() as never);
  await signOutLeadsToSignIn();
});

// The router's test helper fakes the timers, so nothing here waits for resolve().
describe('an answer that comes after another account signed in', () => {
  /** Signs out while a request is out, then in as someone at the same step. */
  async function nextAccountAt(path: string) {
    await signOutLeadsToSignIn();
    await act(async () => mockFake.setSignedIn(true, 'acct-2'));
    await waitFor(() => expect(screen).toHavePathname(path));
    mockSignOut.mockClear();
  }

  test('to Skip leaves that account at its own suggestions', async () => {
    const rpc = await open({ suggestionsDone: false });
    const finish = await screen.findByTestId('suggestions-finish');
    const late = deferred<never>();
    rpc.mockReturnValueOnce(late.promise);
    await fireEvent.press(finish);
    expect(rpc).toHaveBeenLastCalledWith('finish_suggestions', {});
    await nextAccountAt('/suggestions');
    await act(async () => void late.resolve(ok(null) as never));
    expect(mockGate.decision()).toEqual({ kind: 'step', step: '/suggestions' });
  });

  test('to the age question leaves that account signed in', async () => {
    const rpc = await open({ state: 'pending_age' });
    await fireEvent.changeText(await screen.findByTestId('age-month'), '6');
    await fireEvent.changeText(screen.getByTestId('age-year'), '1990');
    const late = deferred<never>();
    rpc.mockReturnValueOnce(late.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    expect(rpc).toHaveBeenLastCalledWith('submit_age_check', expect.anything());
    await nextAccountAt('/age');
    await act(async () => void late.resolve(ok('age_ineligible') as never));
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(screen).toHavePathname('/age');
  });
});

test('a closed account whose session is still here can end it, and the notice stays', async () => {
  await open({ state: 'age_ineligible' });
  await waitFor(() => expect(screen).toHavePathname('/closed'));
  await signOut();
  await waitFor(() => expect(screen.queryByTestId('sign-out-confirm')).toBeNull());
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  expect(screen).toHavePathname('/closed');
  expect(mockGate.decision()).toEqual({ kind: 'step', step: '/sign-in' });
});

test('the deletion step keeps its one button', async () => {
  await open({ state: 'deletion_pending' });
  expect(await screen.findAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
});

test.each([
  ['language', ''],
  ['sign-in', 'en'],
])('a visitor on the %s screen has none', async (name, lang) => {
  await open({ signedIn: false }, '/', lang);
  expect(await screen.findByText(`${name} screen`)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
});

test.each(['/', '/home', '/age'])('the error screen opened at %s offers it', async (url) => {
  const real = fakeAccountClient().client.rpc;
  const opened = open({}, url);
  jest
    .mocked(mockFake.client.rpc)
    .mockImplementation(
      async (name, args) =>
        (name === 'get_gate' ? err('network') : real(name, args as never)) as never,
    );
  await opened;
  await act(async () => undefined);
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  expectAccessible(screen.toJSON() as never);
  await signOutLeadsToSignIn();
});
