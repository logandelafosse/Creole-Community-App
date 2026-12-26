// A day a member uses the app is recorded once: when the gate lets them in,
// and when the app returns to the front on a later day.
import { err } from '@kv/kernel';
import { act, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { createGateController } from '@/gate/controller';

import { deferred } from '../../../tools/jest/deferred';
import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

let heard: ((state: AppStateStatus) => void)[] = [];
const comeBack = () =>
  act(async () => {
    for (const listener of heard) {
      listener('background');
      listener('active');
    }
  });

let now = 0;
beforeEach(() => {
  heard = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    heard.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as never;
  });
  // 8 PM in Louisiana, already the next day in UTC.
  now = Date.parse('2027-01-11T02:00:00Z');
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

function open(account: Parameters<typeof fakeAccountClient>[0] = {}) {
  const fake = fakeAccountClient({ uiLanguage: 'en', ...account });
  const real = fake.client.rpc;
  const rpc = jest.spyOn(fake.client, 'rpc');
  const gate = createGateController({
    client: fake.client,
    languageStore: memoryLanguageStore('en').store,
  });
  const days = () => rpc.mock.calls.filter(([name]) => name === 'touch_active_day').length;
  return { ...fake, real, rpc, gate, days };
}
/** Opens as a member, in the app. */
async function openApp() {
  const app = open();
  app.gate.start();
  await waitFor(() => expect(app.gate.decision()).toEqual({ kind: 'app' }));
  return app;
}

test('a member let into the app has the day recorded once', async () => {
  const { gate, days } = await openApp();
  expect(days()).toBe(1);
  await act(() => gate.refresh());
  await comeBack();
  // Midnight in UTC is not a new day for the community.
  now += 3 * 3_600_000;
  await comeBack();
  expect(days()).toBe(1);
});

test('back at the front on the next day, that day is recorded too', async () => {
  const { days } = await openApp();
  now += 12 * 3_600_000;
  await comeBack();
  await comeBack();
  expect(days()).toBe(2);
});

test('nothing is recorded before the last sign-up step, or for a suspended account', async () => {
  const { gate, account, days } = open({ state: 'pending_rules', profileDone: false });
  gate.start();
  await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/rules' }));
  account.state = 'active';
  await act(() => gate.refresh());
  expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' });
  await comeBack();
  expect(days()).toBe(0);
  gate.finishProfile();
  expect(days()).toBe(1);

  heard = [];
  const suspended = open({ state: 'suspended' });
  suspended.gate.start();
  await waitFor(() => expect(suspended.gate.decision()).toEqual({ kind: 'app' }));
  await comeBack();
  expect(suspended.days()).toBe(0);
  suspended.account.state = 'active';
  await comeBack();
  expect(suspended.days()).toBe(1);
});

test('another account on this phone has its own day', async () => {
  const { gate, days, setSignedIn } = await openApp();
  await act(async () => setSignedIn(true, 'acct-2'));
  await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  expect(days()).toBe(2);
});

test('a day that could not be recorded is tried again at the next return, silently', async () => {
  const { gate, real, rpc, days } = open();
  let fails = true;
  rpc.mockImplementation((name, args) =>
    name === 'touch_active_day' && fails ? Promise.resolve(err('network')) : real(name, args),
  );
  gate.start();
  await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  expect(days()).toBe(1);
  fails = false;
  await comeBack();
  expect(gate.decision()).toEqual({ kind: 'app' });
  expect(days()).toBe(2);
  await comeBack();
  expect(days()).toBe(2);
});

test('a late failure for the account that left does not repeat the next one’s day', async () => {
  const { gate, real, rpc, days, setSignedIn } = open();
  const late = deferred<never>();
  let first = true;
  rpc.mockImplementation((name, args) => {
    if (name !== 'touch_active_day' || !first) return real(name, args);
    first = false;
    return late.promise;
  });
  gate.start();
  await waitFor(() => expect(days()).toBe(1));
  await act(async () => setSignedIn(true, 'acct-2'));
  await waitFor(() => expect(days()).toBe(2));
  await act(() => late.resolve(err('network') as never));
  await comeBack();
  expect(days()).toBe(2);
});
