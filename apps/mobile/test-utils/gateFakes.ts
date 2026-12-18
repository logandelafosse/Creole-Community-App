// Gate test fakes: an account client with a settable gate, and an in-memory language store.
import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import type { LanguageStore, UiLanguage } from '@kv/localization';

export type FakeAccount = {
  signedIn: boolean;
  /** The signed-in account's id. */
  id: string;
  state: string;
  rulesVersionDue: number | null;
  uiLanguage: UiLanguage | null;
  /** The profile step was saved or skipped; null makes the profile read fail. */
  profileDone: boolean | null;
  /** The suggestions step was finished; null makes its read fail. */
  suggestionsDone: boolean | null;
  /** While a deletion is pending: when the account will be purged. */
  purgeAt: string | null;
};

export function fakeAccountClient(start: Partial<FakeAccount> = {}) {
  const account: FakeAccount = {
    signedIn: true,
    id: 'acct-1',
    state: 'active',
    rulesVersionDue: null,
    uiLanguage: null,
    profileDone: true,
    suggestionsDone: true,
    purgeAt: null,
    ...start,
  };
  let emit: (event: string, session: object | null) => void = () => undefined;
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    if (name === 'get_gate') {
      return ok([
        {
          state: account.state,
          rules_version_due: account.rulesVersionDue,
          ui_language: account.uiLanguage,
          purge_at: account.state === 'deletion_pending' ? account.purgeAt : null,
        },
      ]);
    }
    if (name === 'cancel_deletion') {
      account.state = 'active';
      account.purgeAt = null;
      return ok('active');
    }
    if (name === 'suggestions_due') {
      return account.suggestionsDone === null ? err('network') : ok(!account.suggestionsDone);
    }
    if (name === 'save_ui_language') {
      account.uiLanguage = args.lang as UiLanguage;
      return ok(null);
    }
    return ok(null);
  };
  const client = {
    rpc,
    view: async (name: string) => {
      if (name !== 'my_profile') return ok([]);
      if (account.profileDone === null) return err('network');
      return ok([{ actor_id: 'actor-1', languages: null, setup_done: account.profileDone }]);
    },
    auth: {
      getSession: async () => ({
        data: { session: account.signedIn ? { user: { id: account.id } } : null },
        error: null,
      }),
      onAuthStateChange: (cb: typeof emit) => {
        emit = cb;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
  } as unknown as Client;
  return {
    client,
    calls,
    account,
    /** Signs this phone in (as `id`, or the same account) or out, as the auth library would report it. */
    setSignedIn(now: boolean, id = account.id) {
      account.signedIn = now;
      account.id = id;
      emit(now ? 'SIGNED_IN' : 'SIGNED_OUT', now ? { user: { id } } : null);
    },
  };
}

export function memoryLanguageStore(saved: string | null = null) {
  let value = saved;
  const store: LanguageStore = {
    load: async () => value,
    save: async (lang) => {
      value = lang;
    },
  };
  return { store, saved: () => value };
}
