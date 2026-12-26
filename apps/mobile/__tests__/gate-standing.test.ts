// The account's standing can change while the app is open: new rules, a
// suspension, an approval. The gate is read again when the app returns to the
// front and when a call is refused for it.
import { err, ok } from '@kv/kernel';
import { setUiLanguage, uiLanguage } from '@kv/localization';
import { act, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { createGateController, REFUSED_GAP_MS } from '@/gate/controller';
import { callFailed } from '@/gate/refusals';

import { deferred } from '../../../tools/jest/deferred';
import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

let heard: ((state: AppStateStatus) => void)[] = [];
const go = (...states: AppStateStatus[]) =>
  act(async () => {
    for (const state of states) for (const listener of heard) listener(state);
  });
const refuse = (...codes: string[]) => act(async () => codes.forEach((code) => callFailed(code)));

let now = 0;
beforeEach(() => {
  heard = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    heard.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as never;
  });
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  setUiLanguage('en');
  jest.restoreAllMocks();
});

/** A started gate, settled a while ago, with a count of gate reads since then. */
async function open(account: Parameters<typeof fakeAccountClient>[0] = {}) {
  const fake = fakeAccountClient({ uiLanguage: 'en', ...account });
  const rpc = jest.spyOn(fake.client, 'rpc');
  const gate = createGateController({
    client: fake.client,
    languageStore: memoryLanguageStore('en').store,
  });
  gate.start();
  await waitFor(() => expect(gate.decision().kind).not.toBe('loading'));
  rpc.mockClear();
  now += REFUSED_GAP_MS;
  const changed = jest.fn();
  gate.subscribe(changed);
  const reads = () => rpc.mock.calls.filter(([name]) => name === 'get_gate').length;
  return { ...fake, rpc, gate, changed, reads };
}
const RULES_AGAIN = { kind: 'step', step: '/rules?again=1' };

describe('back at the front', () => {
  test('new rules lead to the rules step, and an approval lets the account in', async () => {
    const member = await open();
    member.account.rulesVersionDue = 2;
    await go('background', 'active');
    expect(member.gate.decision()).toEqual(RULES_AGAIN);

    heard = [];
    const waiting = await open({ state: 'pending_approval' });
    waiting.account.state = 'active';
    await go('background', 'active');
    expect(waiting.gate.decision()).toEqual({ kind: 'app' });
  });

  test('when nothing changed, one read goes out and no screen hears of it', async () => {
    const { gate, changed, reads } = await open();
    const before = gate.decision();
    await go('background', 'active');
    expect(reads()).toBe(1);
    expect(changed).not.toHaveBeenCalled();
    expect(gate.decision()).toBe(before);
  });

  test('a system dialog over the app is not a return', async () => {
    const { reads } = await open();
    await go('inactive', 'active');
    expect(reads()).toBe(0);
  });

  test('a read that fails leaves the member in the app, and the next return asks again', async () => {
    const { gate, account, changed, reads, rpc } = await open();
    rpc.mockResolvedValueOnce(err('network'));
    await go('background', 'active');
    expect(reads()).toBe(1);
    expect(gate.decision()).toEqual({ kind: 'app' });
    expect(changed).not.toHaveBeenCalled();
    account.rulesVersionDue = 2;
    await go('background', 'active');
    expect(gate.decision()).toEqual(RULES_AGAIN);
  });

  test('from the error screen, it tries again', async () => {
    const fake = fakeAccountClient();
    jest.spyOn(fake.client, 'rpc').mockResolvedValue(err('network'));
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'error', code: 'network' }));
    jest.mocked(fake.client.rpc).mockRestore();
    await go('background', 'active');
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  });

  test('signed out, nothing is read', async () => {
    const { reads } = await open({ signedIn: false });
    await go('background', 'active');
    expect(reads()).toBe(0);
  });

  test("an answer that comes after another account signed in isn't used", async () => {
    const { gate, account, rpc, setSignedIn } = await open();
    const late = deferred<never>();
    rpc.mockReturnValueOnce(late.promise);
    await go('background', 'active');
    await act(async () => setSignedIn(true, 'acct-2'));
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    expect(account.id).toBe('acct-2');
    await late.resolve(ok([{ state: 'pending_age', rules_version_due: null }]) as never);
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test("it doesn't take the place of a read that a step is waiting for", async () => {
    const { gate, account, reads, rpc } = await open({ state: 'pending_rules' });
    const step = deferred<never>();
    rpc.mockReturnValueOnce(step.promise);
    const refreshed = gate.refresh();
    await go('background', 'active');
    expect(reads()).toBe(1);
    account.state = 'active';
    await step.resolve(ok([{ state: 'active', rules_version_due: null }]) as never);
    await refreshed;
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test('nor of one that still has to say what opens', async () => {
    const { client, gate, account, reads, rpc } = await open({ state: 'pending_approval' });
    const profile = deferred<never>();
    jest.spyOn(client, 'view').mockReturnValueOnce(profile.promise);
    account.state = 'active';
    await go('background', 'active');
    expect(gate.decision()).toEqual({ kind: 'loading' });
    rpc.mockResolvedValue(err('network'));
    await go('background', 'active');
    expect(reads()).toBe(1);
    await act(() => profile.resolve(err('network') as never));
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test('a language chosen here but not saved yet stays', async () => {
    const { rpc } = await open();
    rpc.mockResolvedValueOnce(err('network'));
    await act(async () => setUiLanguage('fr'));
    expect(rpc).toHaveBeenCalledWith('save_ui_language', { lang: 'fr' });
    await go('background', 'active');
    expect(uiLanguage()).toBe('fr');
  });

  test('a language saved while the gate is read again is known as saved', async () => {
    const { account, rpc } = await open();
    const saving = deferred<never>();
    rpc.mockReturnValueOnce(saving.promise);
    await act(async () => setUiLanguage('fr'));
    await go('background', 'active');
    await act(() => saving.resolve(ok(null) as never));
    await act(async () => setUiLanguage('en'));
    expect(rpc).toHaveBeenLastCalledWith('save_ui_language', { lang: 'en' });
    expect(account.uiLanguage).toBe('en');
  });

  test("a language saved late for the account that left doesn't count for the next one", async () => {
    const { account, rpc, setSignedIn } = await open();
    const saving = deferred<never>();
    rpc.mockReturnValueOnce(saving.promise);
    await act(async () => setUiLanguage('fr'));
    await act(async () => setSignedIn(true, 'acct-2'));
    await waitFor(() => expect(uiLanguage()).toBe('en'));
    await act(() => saving.resolve(ok(null) as never));
    rpc.mockClear();
    await act(async () => setUiLanguage('fr'));
    expect(rpc).toHaveBeenCalledWith('save_ui_language', { lang: 'fr' });
    expect(account.uiLanguage).toBe('fr');
  });
});

describe('a call refused for the account’s standing', () => {
  test.each(['rules_not_accepted', 'not_active', 'suspended'])(
    '%s reads the gate',
    async (code) => {
      const { gate, account, reads } = await open();
      account.rulesVersionDue = 2;
      await refuse(code);
      expect(reads()).toBe(1);
      expect(gate.decision()).toEqual(RULES_AGAIN);
    },
  );

  test('any other failure does not', async () => {
    const { reads } = await open();
    await refuse('network', 'forbidden', 'rate_limited');
    expect(reads()).toBe(0);
  });

  test('a screen full of refusals makes one read, and another only after a pause', async () => {
    const { reads } = await open();
    await refuse(...Array.from({ length: 20 }, () => 'not_active'));
    expect(reads()).toBe(1);
    now += REFUSED_GAP_MS - 1;
    await refuse('not_active');
    expect(reads()).toBe(1);
    now += 1;
    await refuse('not_active');
    expect(reads()).toBe(2);
  });

  test('what the gate already says is not asked again', async () => {
    const suspended = await open({ state: 'suspended' });
    await refuse('not_active', 'suspended');
    expect(suspended.reads()).toBe(0);
  });

  test('nor are new rules that are already due', async () => {
    const { reads } = await open({ rulesVersionDue: 2 });
    await refuse('rules_not_accepted');
    expect(reads()).toBe(0);
  });
});
