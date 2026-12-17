// The gate's state on this phone: is a language chosen, is someone signed in,
// and what the server says about their account. Layouts read one Decision
// from it; gate screens call refresh() after each step. After identity lets an
// active account in, the profile step (K36) shows once, until it is saved or
// skipped; identity does not know about profiles, so the app adds that step.
import { getMyProfile } from '@kv/actors';
import type { Client } from '@kv/kernel';
import {
  getGate,
  hasSession,
  nextGateStep,
  saveUiLanguage,
  watchSession,
  type Gate,
  type GateStep,
} from '@kv/identity';
import {
  isUiLanguage,
  restoreUiLanguage,
  setUiLanguage,
  subscribeUiLanguage,
  uiLanguage,
  type LanguageStore,
} from '@kv/localization';

import { clearAvatarCache } from '@/media/avatars';

/** A gate screen: identity's steps, then the app's own profile step. */
export type AppStep = GateStep | '/profile';

export type Decision =
  /** Still reading the device and the account. */
  | { kind: 'loading' }
  /** This build has no backend settings, so there is no account to guard. */
  | { kind: 'open' }
  | { kind: 'error'; code: string }
  | { kind: 'step'; step: AppStep }
  | { kind: 'app' };

export type GateController = {
  /** Reads the device and the session once; later calls do nothing. */
  start(): void;
  /** Reads the account's gate again (after a gate step, or to retry). */
  refresh(): Promise<void>;
  /** Keeps the language shown now as this phone's choice (the first screen). */
  chooseLanguage(): void;
  /** The profile step was saved or skipped; the app opens. */
  finishProfile(): void;
  decision(): Decision;
  subscribe(listener: () => void): () => void;
  /** A screen opened before the gate let the account in, to open after it. */
  rememberResume(path: string): void;
  resume(): string | null;
  clearResume(): void;
};

type Deps = { client: Client | null; languageStore: LanguageStore };

export function createGateController({ client, languageStore }: Deps): GateController {
  const listeners = new Set<() => void>();
  let started = false;
  let languageChosen = false;
  let signedIn: boolean | null = null;
  let gate: Gate | null = null;
  /** Null until read for an active account. A failed read never holds the app back. */
  let profileDue: boolean | null = null;
  let error: string | null = null;
  let reads = 0;
  let resumePath: string | null = null;
  let current: Decision = client ? { kind: 'loading' } : { kind: 'open' };

  function compute(): Decision {
    if (!client) return { kind: 'open' };
    if (signedIn === null) return { kind: 'loading' };
    if (signedIn && !gate) return error ? { kind: 'error', code: error } : { kind: 'loading' };
    const step = nextGateStep({ languageChosen, gate: signedIn ? gate : null });
    if (step !== 'app') return { kind: 'step', step };
    if (gate?.state !== 'active') return { kind: 'app' };
    if (profileDue === null) return { kind: 'loading' };
    return profileDue ? { kind: 'step', step: '/profile' } : { kind: 'app' };
  }

  async function readProfile(c: Client, mine: number) {
    const res = await getMyProfile(c);
    if (mine !== reads) return;
    profileDue = res.ok ? !res.value.setupDone : false;
    update();
  }

  function update() {
    const next = compute();
    const same =
      next.kind === current.kind &&
      (next.kind !== 'step' || (current.kind === 'step' && next.step === current.step)) &&
      (next.kind !== 'error' || (current.kind === 'error' && next.code === current.code));
    if (same) return;
    current = next;
    for (const listener of listeners) listener();
  }

  // The account's saved language wins on a new phone; an account with none
  // saved takes the one chosen on this phone.
  async function syncLanguage(c: Client, g: Gate) {
    if (g.uiLanguage) {
      languageChosen = true;
      if (g.uiLanguage !== uiLanguage()) setUiLanguage(g.uiLanguage);
      return;
    }
    if (g.state === 'age_ineligible') return;
    const lang = uiLanguage();
    const res = await saveUiLanguage(c, lang);
    if (res.ok && gate === g) gate = { ...g, uiLanguage: lang };
  }

  async function refresh() {
    if (!client || !signedIn) return;
    const mine = ++reads;
    const res = await getGate(client);
    if (mine !== reads) return;
    if (res.ok) {
      gate = res.value;
      error = null;
      update();
      if (res.value.state === 'active' && profileDue === null) await readProfile(client, mine);
      await syncLanguage(client, res.value);
    } else {
      error = res.code;
      update();
    }
  }

  async function onSession(now: boolean) {
    // Token refreshes report "signed in" again; nothing changed then.
    if (now === signedIn && (!now || gate)) return;
    signedIn = now;
    if (!now) {
      // Photos were looked up as the account that left.
      clearAvatarCache();
      gate = null;
      profileDue = null;
      error = null;
      reads += 1;
      update();
      return;
    }
    update();
    await refresh();
  }

  return {
    start() {
      if (started) return;
      started = true;
      if (!client) {
        void restoreUiLanguage(languageStore);
        return;
      }
      void (async () => {
        const saved = await languageStore.load().catch(() => null);
        languageChosen = isUiLanguage(saved);
        await restoreUiLanguage(languageStore);
        subscribeUiLanguage(() => {
          const lang = uiLanguage();
          if (!signedIn || !gate || gate.uiLanguage === lang || gate.state === 'age_ineligible') {
            return;
          }
          const saving = gate;
          void saveUiLanguage(client, lang).then((res) => {
            if (res.ok && gate === saving) gate = { ...saving, uiLanguage: lang };
          });
        });
        watchSession(client, (now) => void onSession(now));
        const session = await hasSession(client);
        await onSession(session.ok && session.value);
      })();
    },
    refresh,
    chooseLanguage() {
      setUiLanguage(uiLanguage());
      languageChosen = true;
      update();
    },
    finishProfile() {
      profileDue = false;
      update();
    },
    decision: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rememberResume(path) {
      resumePath = path;
    },
    resume: () => resumePath,
    clearResume() {
      resumePath = null;
    },
  };
}
