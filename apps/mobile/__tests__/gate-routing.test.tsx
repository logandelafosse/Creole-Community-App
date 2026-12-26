import { buildShareLink } from '@kv/kernel';
import { act, waitFor } from '@testing-library/react-native';
import Constants from 'expo-constants';
import { router, Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import fs from 'node:fs';
import path from 'node:path';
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
import { makeConfig } from '../app.config';
import { redirectSystemPath } from '../app/+native-intent';
import NotFound from '../app/+not-found';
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

  test('the screen opened during the gate is remembered, and forgotten once it opens', async () => {
    const fake = await open('/post/7', { state: 'pending_rules' });
    expect(await screen.findByText('rules screen')).toBeTruthy();
    expect(mockGate.resume()).toBe('/post/7');
    fake.account.state = 'active';
    await act(() => mockGate.refresh());
    await waitFor(() => expect(screen.getByText('post screen')).toBeTruthy());
    expect(mockGate.resume()).toBeNull();
    // A later redirect from the entry point goes to Home, not the old post.
    await act(async () => router.replace('/'));
    await waitFor(() => expect(screen.getByText('home screen')).toBeTruthy());
    expect(screen).toHavePathname('/home');
  });

  test('after a sign-out, the next account opens at Home, not where the last one was', async () => {
    const fake = await open('/post/7', { state: 'active' });
    expect(await screen.findByText('post screen')).toBeTruthy();
    await act(async () => fake.setSignedIn(false));
    expect(await screen.findByText('sign-in screen')).toBeTruthy();
    expect(mockGate.resume()).toBeNull();
    await act(async () => fake.setSignedIn(true, 'acct-2'));
    await waitFor(() => expect(screen.getByText('home screen')).toBeTruthy());
    expect(screen).toHavePathname('/home');
  });

  test('a link opened after a sign-out opens for whoever signs in', async () => {
    const fake = await open('/post/7', { state: 'active' });
    expect(await screen.findByText('post screen')).toBeTruthy();
    await act(async () => fake.setSignedIn(false));
    expect(await screen.findByText('sign-in screen')).toBeTruthy();
    await act(async () => router.push('/post/9'));
    expect(await screen.findByText('sign-in screen')).toBeTruthy();
    await act(async () => fake.setSignedIn(true, 'acct-2'));
    await waitFor(() => expect(screen.getByText('post screen')).toBeTruthy());
    expect(screen).toHavePathname('/post/9');
  });

  test('a link one account opened during its steps is forgotten when it signs out', async () => {
    const fake = await open('/post/7', { state: 'pending_rules' });
    expect(await screen.findByText('rules screen')).toBeTruthy();
    expect(mockGate.resume()).toBe('/post/7');
    await act(async () => fake.setSignedIn(false));
    expect(await screen.findByText('sign-in screen')).toBeTruthy();
    expect(mockGate.resume()).toBeNull();
  });

  test('the start screen is never remembered', async () => {
    await open('/', { state: 'pending_rules' });
    expect(await screen.findByText('rules screen')).toBeTruthy();
    expect(mockGate.resume()).toBeNull();
  });

  test('the delete screen is never remembered', async () => {
    await open('/delete-account', { state: 'pending_rules' });
    expect(await screen.findByText('rules screen')).toBeTruthy();
    expect(mockGate.resume()).toBeNull();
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

// K104: the web app is for members only (ADR 0012). Every route in app/ is
// opened as a signed-out visitor; only the language and sign-in screens show
// (and the closing notice, which holds no member content, when asked for by
// name). A new route outside the gate's layouts fails here. Expo Router's own
// screens are covered too: /_sitemap is turned off in app.config.ts, and an
// address that matches nothing goes to app/+not-found.tsx, which sends it to
// the start.
describe('a signed-out visitor', () => {
  const appDir = path.join(__dirname, '..', 'app');
  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? files(full) : [path.relative(appDir, full)];
    });
  const keys = files(appDir)
    .filter((f) => /\.tsx$/.test(f) && !path.basename(f).startsWith('+'))
    .map((f) =>
      f
        .replace(/\.tsx$/, '')
        .split(path.sep)
        .join('/'),
    );

  // Each route renders its key; the root, app and gate layouts are the real ones.
  const realRoutes = Object.fromEntries(
    keys.map((key) => {
      if (key === '_layout') return [key, () => <Slot />];
      if (key === 'index') return [key, Index];
      if (key === '(app)/_layout') return [key, AppLayout];
      if (key === '(gate)/_layout') return [key, GateLayout];
      if (key.endsWith('_layout')) return [key, () => <Slot />];
      return [key, screenText(key)];
    }),
  );
  realRoutes['+not-found'] = NotFound;

  // Jest's expo-constants has no app config; give Expo Router the options the
  // app's config passes it, as the config plugin does in a build.
  const routerOptions = makeConfig('production').plugins?.find(
    (p) => Array.isArray(p) && p[0] === 'expo-router',
  )?.[1] as Record<string, unknown> | undefined;
  const expoConfig = Constants.expoConfig as { extra?: Record<string, unknown> };
  const extraBefore = expoConfig.extra;
  beforeAll(() => {
    expoConfig.extra = { ...extraBefore, router: routerOptions };
  });
  afterAll(() => {
    expoConfig.extra = extraBefore;
  });
  // The URL of each screen: groups dropped, [id] filled in, index as the folder.
  const urls = keys
    .filter((key) => !key.endsWith('_layout'))
    .map(
      (key) =>
        '/' +
        key
          .split('/')
          .filter((s) => !/^\(.*\)$/.test(s) && s !== 'index')
          .map((s) => (/^\[.*\]$/.test(s) ? '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21' : s))
          .join('/'),
    )
    .concat(['/_sitemap', '/no-such-page', '/post/3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21/extra']);
  // Help and feedback sits outside both groups on purpose (PRD 3.2): visitors
  // and accounts at the gate can tell the team about a problem. It shows no
  // member content and reads nothing behind the gate.
  const isFeedback = (url: string) => url === '/feedback' || url.startsWith('/feedback/');

  test('the app has every route this test expects to find', () => {
    expect(urls).toEqual(
      expect.arrayContaining([
        '/',
        '/home',
        '/post/3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21',
        '/sign-in',
        '/language',
        '/admin',
      ]),
    );
    expect(
      keys.every((k) => k === '_layout' || k === 'index' || /^(\((app|gate)\)|feedback)\//.test(k)),
    ).toBe(true);
  });

  test.each(urls.filter((u) => !isFeedback(u)).map((u) => [u]))(
    'opening %s shows only language or sign-in',
    async (url) => {
      mockGate = createGateController({
        client: fakeAccountClient({ signedIn: false }).client,
        languageStore: memoryLanguageStore('en').store,
      });
      mockGate.start();
      await renderRouter(realRoutes, { initialUrl: url });
      const shown = url === '/language' || url === '/closed' ? url : '/sign-in';
      expect(await screen.findByText(`(gate)${shown} screen`)).toBeTruthy();
      expect(screen).toHavePathname(shown);
      expect(screen.queryByText(/^\(app\)/)).toBeNull();
    },
  );

  test.each(urls.filter(isFeedback).map((u) => [u]))('%s opens for a visitor', async (url) => {
    mockGate = createGateController({
      client: fakeAccountClient({ signedIn: false }).client,
      languageStore: memoryLanguageStore('en').store,
    });
    mockGate.start();
    await renderRouter(realRoutes, { initialUrl: url });
    expect(await screen.findByText(/^feedback\//)).toBeTruthy();
    expect(screen).toHavePathname(url);
    expect(screen.queryByText(/^\(app\)/)).toBeNull();
  });
});
