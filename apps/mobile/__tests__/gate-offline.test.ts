// The gate over the real auth library, with only the network and the phone's
// storage faked: how it reports a session it can't renew is what this is about.
import { createClient } from '@kv/kernel';
import { waitFor } from '@testing-library/react-native';

import { createGateController } from '@/gate/controller';

import { deferred } from '../../../tools/jest/deferred';
import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

const KEY = 'sb-project-auth-token';
/** Longer than auth-js goes on trying one renewal. */
const GIVE_UP_MS = 40_000;

const session = (expiresInSeconds: number) => ({
  access_token: 'access',
  refresh_token: 'refresh',
  token_type: 'bearer',
  expires_in: expiresInSeconds,
  expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  user: { id: 'acct-1' },
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

type Network = 'offline' | 'online' | 'server_down' | 'token_refused';

/** An app whose stored session has run out, opened on `network`. */
function open(start: Network) {
  const kept = new Map([[KEY, JSON.stringify(session(-3600))]]);
  let network = start;
  const client = createClient({
    url: 'https://project.example.test',
    publishableKey: 'key',
    storage: {
      getItem: async (k) => kept.get(k) ?? null,
      setItem: async (k, v) => void kept.set(k, v),
      removeItem: async (k) => void kept.delete(k),
    },
    fetch: async (input) => {
      const { pathname } = new URL(String(input));
      if (network === 'offline') throw new TypeError('Network request failed');
      if (network === 'server_down') return json(503, { message: 'try later' });
      if (pathname.endsWith('/token')) {
        return network === 'token_refused'
          ? json(400, { code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' })
          : json(200, session(3600));
      }
      if (pathname.endsWith('/get_gate')) {
        return json(200, [
          { state: 'active', rules_version_due: null, ui_language: 'en', purge_at: null },
        ]);
      }
      if (pathname.endsWith('/my_profile')) {
        return json(200, [{ actor_id: 'actor-1', languages: null, setup_done: true }]);
      }
      return json(200, false);
    },
  });
  const forgetAccount = jest.fn();
  const gate = createGateController({
    client,
    languageStore: memoryLanguageStore('en').store,
    forgetAccount,
  });
  gate.start();
  return {
    client,
    gate,
    forgetAccount,
    kept,
    go: (next: Network) => {
      network = next;
    },
  };
}

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  jest.useFakeTimers();
  // auth-js logs a renewal that failed.
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('opened with a session that has run out', () => {
  test.each(['offline', 'server_down'] as const)(
    '%s: an error to retry, with nothing forgotten, and Retry opens the app once it can',
    async (network) => {
      const { gate, forgetAccount, kept, go } = open(network);
      await wait(GIVE_UP_MS);
      expect(gate.decision()).toEqual({ kind: 'error', code: 'network' });
      expect(forgetAccount).not.toHaveBeenCalled();
      expect(kept.has(KEY)).toBe(true);

      // Still offline: the screen says that it tries, then shows the error again.
      const retry = gate.refresh();
      expect(gate.decision()).toEqual({ kind: 'loading' });
      await wait(GIVE_UP_MS);
      await retry;
      expect(gate.decision()).toEqual({ kind: 'error', code: 'network' });

      // Back online, the next press works at once.
      go('online');
      void gate.refresh();
      await wait(0);
      expect(gate.decision()).toEqual({ kind: 'app' });
      expect(forgetAccount).not.toHaveBeenCalled();
      // The same session all along: no sign-in.
      expect(gate.takeSignIn()).toBe(false);
    },
  );

  test('back online, the app also opens by itself', async () => {
    const { gate, forgetAccount, go } = open('offline');
    await wait(GIVE_UP_MS);
    go('online');
    await wait(3 * 60_000);
    expect(gate.decision()).toEqual({ kind: 'app' });
    expect(forgetAccount).not.toHaveBeenCalled();
    expect(gate.takeSignIn()).toBe(false);
  });

  test('a session the server ended goes to sign-in, and what it kept is forgotten', async () => {
    const { gate, forgetAccount, kept } = open('token_refused');
    await wait(GIVE_UP_MS);
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });
    expect(forgetAccount).toHaveBeenCalledTimes(1);
    expect(kept.has(KEY)).toBe(false);
  });

  test('ended while the phone was offline: the retry goes to sign-in', async () => {
    const { gate, forgetAccount, go } = open('offline');
    await wait(GIVE_UP_MS);
    go('token_refused');
    void gate.refresh();
    await wait(GIVE_UP_MS);
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });
    expect(forgetAccount).toHaveBeenCalledTimes(1);
  });

  test('signing out from the error screen, still offline, goes to sign-in', async () => {
    const { client, gate, forgetAccount } = open('offline');
    await wait(GIVE_UP_MS);
    void client.auth.signOut({ scope: 'local' });
    await wait(GIVE_UP_MS);
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });
    expect(forgetAccount).toHaveBeenCalledTimes(1);
  });

  test('online, the app opens as usual', async () => {
    const { gate } = open('online');
    await wait(0);
    expect(gate.decision()).toEqual({ kind: 'app' });
  });
});

test.each([null, JSON.stringify({ user: { id: 'acct-1' } })])(
  'a session renewed while the stored one is read opens the app (stored: %s)',
  async (stored) => {
    jest.useRealTimers();
    const fake = fakeAccountClient({ signedIn: false });
    const read = deferred<string | null>();
    const getItem = jest.fn(() => read.promise);
    Object.assign(fake.client.auth, { storageKey: KEY, storage: { getItem } });
    const forgetAccount = jest.fn();
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
      forgetAccount,
    });
    gate.start();
    // Until the stored session's read is under way.
    await waitFor(() => expect(getItem).toHaveBeenCalled());
    fake.setSignedIn(true);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    await read.resolve(stored);
    expect(gate.decision()).toEqual({ kind: 'app' });
    expect(forgetAccount).not.toHaveBeenCalled();
  },
);
