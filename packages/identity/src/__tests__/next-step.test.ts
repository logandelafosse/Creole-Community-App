import { ok, type Client } from '@kv/kernel';

import { nextGateStep, saveUiLanguage, watchSession, type AccessState, type Gate } from '../index';

const gate = (state: AccessState, rulesVersionDue: number | null = null): Gate => ({
  state,
  rulesVersionDue,
  uiLanguage: null,
});

describe('nextGateStep', () => {
  it('starts with the language, then sign-in', () => {
    expect(nextGateStep({ languageChosen: false, gate: null })).toBe('/language');
    expect(nextGateStep({ languageChosen: true, gate: null })).toBe('/sign-in');
  });

  it.each([
    ['pending_age', '/age'],
    ['pending_invite', '/invite'],
    ['pending_approval', '/approval'],
    ['pending_rules', '/rules'],
    ['age_ineligible', '/closed'],
    ['active', 'app'],
    ['suspended', 'app'],
    ['deletion_pending', '/deletion'],
  ] as const)('sends %s to %s', (state, step) => {
    expect(nextGateStep({ languageChosen: true, gate: gate(state) })).toBe(step);
  });

  it('asks a member to accept a new rules version before the app', () => {
    expect(nextGateStep({ languageChosen: true, gate: gate('active', 2) })).toBe('/rules?again=1');
  });

  it('shows a pending deletion its own screen, even with new rules due', () => {
    expect(nextGateStep({ languageChosen: true, gate: gate('deletion_pending', 2) })).toBe(
      '/deletion',
    );
  });

  it('only an allowed state ever reaches the app', () => {
    const states: AccessState[] = [
      'pending_age',
      'pending_invite',
      'pending_approval',
      'pending_rules',
      'age_ineligible',
      'deletion_pending',
    ];
    for (const state of states) {
      expect(nextGateStep({ languageChosen: true, gate: gate(state) })).not.toBe('app');
    }
  });
});

describe('saveUiLanguage', () => {
  it('saves the language to the account', async () => {
    const rpc = jest.fn(async () => ok(null));
    const client = { rpc } as unknown as Client;
    await expect(saveUiLanguage(client, 'fr')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('save_ui_language', { lang: 'fr' });
  });
});

describe('watchSession', () => {
  it('reports sign-in, with the account, and sign-out, and can stop', () => {
    let emit: (event: string, session: object | null) => void = () => undefined;
    const unsubscribe = jest.fn();
    const client = {
      auth: {
        onAuthStateChange: (cb: typeof emit) => {
          emit = cb;
          return { data: { subscription: { unsubscribe } } };
        },
      },
    } as unknown as Client;
    const listener = jest.fn();
    const stop = watchSession(client, listener);
    emit('SIGNED_IN', { user: { id: 'acct-1' } });
    emit('SIGNED_OUT', null);
    expect(listener.mock.calls).toEqual([
      [true, 'acct-1'],
      [false, null],
    ]);
    stop();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
