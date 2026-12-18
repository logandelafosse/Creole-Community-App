import { buildShareLink } from '@kv/kernel';
import { act, waitFor } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { createGateController, type GateController } from '@/gate/controller';

import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

// The layouts read the app's gate; each test gives them one over a fake account.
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

// Push setup (K71) has its own tests; here the layouts render without it.
jest.mock('@/push', () => ({ PushSetup: () => null }));

/* eslint-disable import/first -- the layouts load after the mocks above */
import { redirectSystemPath } from '../app/+native-intent';
import AppLayout from '../app/(app)/_layout';
import GateLayout from '../app/(gate)/_layout';
import Index from '../app/index';
/* eslint-enable import/first */

function screenText(name: string) {
  return function Screen() {
    return <Text>{name} screen</Text>;
  };
}

const routes = {
  _layout: () => <Slot />,
  index: Index,
  '(app)/_layout': AppLayout,
  '(app)/home': screenText('home'),
  '(app)/post/[id]': screenText('post'),
  '(app)/delete-account': screenText('delete-account'),
  '(gate)/_layout': GateLayout,
  '(gate)/language': screenText('language'),
  '(gate)/sign-in': screenText('sign-in'),
  '(gate)/age': screenText('age'),
  '(gate)/invite': screenText('invite'),
  '(gate)/rules': screenText('rules'),
  '(gate)/closed': screenText('closed'),
  '(gate)/deletion': screenText('deletion'),
  '(gate)/profile': screenText('profile'),
  '(gate)/suggestions': screenText('suggestions'),
};

async function open(url: string, account: Parameters<typeof fakeAccountClient>[0], lang = 'en') {
  const fake = fakeAccountClient(account);
  mockGate = createGateController({
    client: fake.client,
    languageStore: memoryLanguageStore(lang).store,
  });
  mockGate.start();
  await renderRouter(routes, { initialUrl: url });
  return fake;
}

describe('gate routing', () => {
  test('no app screen renders for an account that is not active', async () => {
    await open('/home', { state: 'pending_age' });
    expect(await screen.findByText('age screen')).toBeTruthy();
    expect(screen.queryByText('home screen')).toBeNull();
    expect(screen).toHavePathname('/age');
  });

  test('an active account opens the app', async () => {
    await open('/', { state: 'active' });
    expect(await screen.findByText('home screen')).toBeTruthy();
  });

  test('a visitor starts with the language screen', async () => {
    await open('/age', { signedIn: false }, '');
    expect(await screen.findByText('language screen')).toBeTruthy();
  });

  test('a signed-in account sees only its own step', async () => {
    await open('/rules', { state: 'pending_invite' });
    expect(await screen.findByText('invite screen')).toBeTruthy();
  });

  test('a member with new rules due is asked before the app', async () => {
    await open('/home', { state: 'active', rulesVersionDue: 2 });
    expect(await screen.findByText('rules screen')).toBeTruthy();
  });

  test('an account waiting to be deleted sees its deletion screen, not the app', async () => {
    const fake = await open('/home', { state: 'deletion_pending', rulesVersionDue: 2 });
    expect(await screen.findByText('deletion screen')).toBeTruthy();
    expect(screen.queryByText('home screen')).toBeNull();
    expect(screen).toHavePathname('/deletion');
    // Cancelled: the account is back, and only then the app opens.
    fake.account.state = 'active';
    fake.account.rulesVersionDue = null;
    await act(() => mockGate.refresh());
    await waitFor(() => expect(screen.getByText('home screen')).toBeTruthy());
  });

  test('after a cancelled deletion the app opens at Home, not the delete screen', async () => {
    const fake = await open('/delete-account', { state: 'active' });
    expect(await screen.findByText('delete-account screen')).toBeTruthy();
    // The request went through but this phone is still signed in.
    fake.account.state = 'deletion_pending';
    await act(() => mockGate.refresh());
    expect(await screen.findByText('deletion screen')).toBeTruthy();
    fake.account.state = 'active';
    await act(() => mockGate.refresh());
    await waitFor(() => expect(screen.getByText('home screen')).toBeTruthy());
    expect(screen).toHavePathname('/home');
  });

  test('a link opened during the gate opens once the account is through', async () => {
    const fake = await open('/post/7', { state: 'pending_rules' });
    expect(await screen.findByText('rules screen')).toBeTruthy();
    fake.account.state = 'active';
    await act(() => mockGate.refresh());
    await waitFor(() => expect(screen.getByText('post screen')).toBeTruthy());
    expect(screen).toHavePathname('/post/7');
  });

  test('a shared link opens the post for a member', async () => {
    const id = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
    const path = redirectSystemPath({ path: buildShareLink('post', id), initial: true });
    await open(path, { state: 'active' });
    expect(await screen.findByText('post screen')).toBeTruthy();
    expect(screen).toHavePathname(`/post/${id}`);
  });

  test('with no session, a shared link is kept through sign-in and every gate step', async () => {
    const id = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
    const path = redirectSystemPath({ path: buildShareLink('post', id), initial: true });
    const fake = await open(path, {
      signedIn: false,
      state: 'pending_rules',
      profileDone: false,
      suggestionsDone: false,
    });
    expect(await screen.findByText('sign-in screen')).toBeTruthy();
    expect(screen.queryByText('post screen')).toBeNull();

    await act(async () => fake.setSignedIn(true));
    expect(await screen.findByText('rules screen')).toBeTruthy();
    fake.account.state = 'active';
    await act(() => mockGate.refresh());
    expect(await screen.findByText('profile screen')).toBeTruthy();
    await act(async () => mockGate.finishProfile());
    // The K59 suggestions step comes last; the post opens after it.
    expect(await screen.findByText('suggestions screen')).toBeTruthy();
    expect(screen.queryByText('post screen')).toBeNull();
    await act(async () => mockGate.finishSuggestions());
    await waitFor(() => expect(screen.getByText('post screen')).toBeTruthy());
    expect(screen).toHavePathname(`/post/${id}`);
  });
});
