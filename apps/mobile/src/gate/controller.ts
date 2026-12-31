// The gate's state on this phone: is a language chosen, is someone signed in,
// and what the server says about their account. Layouts read one Decision
// from it; gate screens call refresh() after each step. After identity lets an
// active account in, the profile step (K36) and then the suggestions step
// (K59) each show once, until finished; identity knows about neither, so the
// app adds them. The account's standing can change while the app is open (new
// rules, a suspension), so the gate is also read again when the app returns to
// the front and when a call is refused for it.
import { getMyProfile } from '@kv/actors';
import { suggestionsDue } from '@kv/feed';
import type { Client } from '@kv/kernel';
import {
  communityDay,
  getGate,
  hasSession,
  nextGateStep,
  retrySession,
  saveUiLanguage,
  signedInAccount,
  storedAccount,
  watchSession,
  touchActiveDay,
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
import type { Href } from 'expo-router';

import { onFront } from '@/front';
import { clearAvatarCache } from '@/media/avatars';
import { clearPostPhotoCache } from '@/media/postPhotos';
import { clearChanges } from '@/changes';
import { clearRemovedPosts } from '@/post/removed';
import { clearMyProfile } from '@/profile/store';

import { watchRefusals } from './refusals';

/** After a gate read, how long refused calls wait before they cause another. */
export const REFUSED_GAP_MS = 10_000;

/** A gate screen: identity's steps, then the app's own profile and suggestions steps. */
export type AppStep = GateStep | '/profile' | '/suggestions';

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
  /** Reads the account's gate again (after a gate step), or what failed to be read (to retry). */
  refresh(): Promise<void>;
  /** Keeps the language shown now as this phone's choice (the first screen). */
  chooseLanguage(): void;
  /** The profile step was saved or skipped; the app opens. */
  finishProfile(): void;
  /** The suggestions step was skipped or continued; the app opens. */
  finishSuggestions(): void;
  decision(): Decision;
  subscribe(listener: () => void): () => void;
  /** A screen opened before the gate let the account in, to open after it. */
  rememberResume(path: string): void;
  resume(): Href | null;
  clearResume(): void;
  /**
   * True once after someone signs in, or switches account, while the app runs.
   * Never for an app that opens with a kept session, or that comes back to the front.
   */
  takeSignIn(): boolean;
};

type Deps = {
  client: Client | null;
  languageStore: LanguageStore;
  /** Forgets what this phone kept for the account (drafts, notes): at sign-out and deletion. */
  forgetAccount?: () => void;
  /** Forgets the emailed code that is out: once someone signs in, and at sign-out. */
  forgetSentCode?: () => void;
};

export function createGateController({
  client,
  languageStore,
  forgetAccount = () => undefined,
  forgetSentCode = () => undefined,
}: Deps): GateController {
  const listeners = new Set<() => void>();
  let started = false;
  let languageChosen = false;
  /** Null until known: at the start, and while a kept session can't be checked. */
  let signedIn: boolean | null = null;
  /** The signed-in account's id, when known. */
  let accountId: string | null = null;
  let gate: Gate | null = null;
  /** Null until read for an active account. A failed read never holds the app back. */
  let profileDue: boolean | null = null;
  /** The same for the suggestions step. */
  let suggestionsLeft: boolean | null = null;
  let error: string | null = null;
  let reads = 0;
  /** When the last read started. */
  let readAt = 0;
  /** Reads that the start, a step or a person is waiting for. */
  let awaited = 0;
  /** The account and day last recorded as active, or being recorded now. */
  let recorded = '';
  let resumePath: Href | null = null;
  /** Someone signed in, and takeSignIn() hasn't said so yet. */
  let newSignIn = false;
  let current: Decision = client ? { kind: 'loading' } : { kind: 'open' };

  function compute(): Decision {
    if (!client) return { kind: 'open' };
    if (signedIn === null || (signedIn && !gate)) {
      return error ? { kind: 'error', code: error } : { kind: 'loading' };
    }
    const step = nextGateStep({ languageChosen, gate: signedIn ? gate : null });
    if (step !== 'app') return { kind: 'step', step };
    if (gate?.state !== 'active') return { kind: 'app' };
    if (profileDue === null || suggestionsLeft === null) return { kind: 'loading' };
    if (profileDue) return { kind: 'step', step: '/profile' };
    return suggestionsLeft ? { kind: 'step', step: '/suggestions' } : { kind: 'app' };
  }

  async function readSteps(c: Client, mine: number) {
    const [profile, suggestions] = await Promise.all([getMyProfile(c), suggestionsDue(c)]);
    if (mine !== reads) return;
    profileDue = profile.ok ? !profile.value.setupDone : false;
    suggestionsLeft = suggestions.ok ? suggestions.value : false;
    update();
  }

  // Records a day once the member is in the app. A failure shows nowhere: the
  // next return to the front, or gate read, tries again.
  async function recordDay() {
    if (!client || current.kind !== 'app' || gate?.state !== 'active') return;
    const day = `${accountId} ${communityDay(Date.now())}`;
    if (day === recorded) return;
    recorded = day;
    const res = await touchActiveDay(client);
    if (!res.ok && recorded === day) recorded = '';
  }

  function update() {
    const next = compute();
    const same =
      next.kind === current.kind &&
      (next.kind !== 'step' || (current.kind === 'step' && next.step === current.step)) &&
      (next.kind !== 'error' || (current.kind === 'error' && next.code === current.code));
    if (!same) {
      current = next;
      for (const listener of listeners) listener();
    }
    void recordDay();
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
    awaited += 1;
    try {
      await read(false);
    } finally {
      awaited -= 1;
    }
  }

  // Nobody waits for this one: it never takes the place of a read that
  // someone does, or that still has to say what opens, and when it fails the
  // account stays where it is.
  function recheck() {
    if (awaited === 0 && current.kind !== 'loading') void read(true);
  }

  // Calls refused for the account's standing. One that the gate already
  // explains tells nothing new, and a screen full of them makes one read.
  function onRefused(code: string) {
    if (!gate) return;
    const known =
      code === 'rules_not_accepted' ? gate.rulesVersionDue !== null : gate.state !== 'active';
    if (!known && Date.now() - readAt >= REFUSED_GAP_MS) recheck();
  }

  async function read(quiet: boolean) {
    if (!client || !signedIn) return;
    const mine = ++reads;
    readAt = Date.now();
    const res = await getGate(client);
    if (mine !== reads) return;
    if (res.ok) {
      // A quiet read leaves the language alone: this phone's may not be saved yet.
      const held = quiet ? gate : null;
      gate = held ? { ...res.value, uiLanguage: held.uiLanguage } : res.value;
      error = null;
      if (gate.state === 'deletion_pending') forgetAccount();
      update();
      if (res.value.state === 'active' && (profileDue === null || suggestionsLeft === null)) {
        await readSteps(client, mine);
      }
      if (!held) await syncLanguage(client, res.value);
    } else {
      error = res.code;
      update();
    }
  }

  async function readSession(c: Client, read: typeof hasSession) {
    const session = await read(c);
    const now = session.ok && session.value;
    await onSession(now, now ? await signedInAccount(c) : null);
  }

  /** Retry, while a kept session can't be checked: loading, as auth-js tries for up to half a minute. */
  function askAgain(c: Client) {
    error = null;
    update();
    return readSession(c, retrySession);
  }

  async function onSession(now: boolean, account: string | null) {
    if (client && !now && signedIn === null) {
      // No session, yet one is still stored: it ran out and couldn't be renewed
      // (offline, or the server is down). auth-js removes one that really ended
      // before it says so.
      const kept = await storedAccount(client);
      // Another report settled it meanwhile.
      if (signedIn !== null) return;
      if (kept) {
        error = 'network';
        return update();
      }
    }
    // Another account signed in with no sign-out between: as if the first left.
    const switched = Boolean(now && signedIn && account && accountId && account !== accountId);
    if (now && account) accountId = account;
    // Token refreshes report "signed in" again; nothing changed then.
    if (!switched && now === signedIn && (!now || gate)) return;
    // Not when a phone nobody is signed in on starts: the code may still be typed.
    if (now || signedIn) forgetSentCode();
    // From null, the app opened with this session: that is no sign-in.
    newSignIn = now && (newSignIn || switched || signedIn === false);
    signedIn = now;
    if (!now || switched) {
      // Photos were looked up, posts deleted and people blocked as the account
      // that left, and its profile and drafts are its own.
      clearMyProfile();
      clearAvatarCache();
      clearPostPhotoCache();
      forgetAccount();
      clearRemovedPosts();
      clearChanges();
      gate = null;
      profileDue = null;
      suggestionsLeft = null;
      error = null;
      reads += 1;
    }
    if (!now) {
      accountId = null;
      // A screen that account opened is not the next one's to open.
      resumePath = null;
    }
    update();
    if (!now) return;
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
          const owner = accountId;
          void saveUiLanguage(client, lang).then((res) => {
            if (res.ok && gate && accountId === owner) gate = { ...gate, uiLanguage: lang };
          });
        });
        onFront(recheck);
        watchRefusals(onRefused);
        watchSession(client, (now, account) => void onSession(now, account));
        await readSession(client, hasSession);
      })();
    },
    refresh: () => (client && signedIn === null && error ? askAgain(client) : refresh()),
    chooseLanguage() {
      setUiLanguage(uiLanguage());
      languageChosen = true;
      update();
    },
    finishProfile() {
      profileDue = false;
      update();
    },
    finishSuggestions() {
      suggestionsLeft = false;
      update();
    },
    decision: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rememberResume(path) {
      // usePathname() types a live path as string, but it names a route that was just open.
      resumePath = path as Href;
    },
    resume: () => resumePath,
    clearResume() {
      resumePath = null;
    },
    takeSignIn() {
      const was = newSignIn;
      newSignIn = false;
      return was;
    },
  };
}
