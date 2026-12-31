import { setUiLanguage, uiLanguage } from '@kv/localization';
import { waitFor } from '@testing-library/react-native';

import { hidingChanged, moment } from '@/changes';
import { createGateController } from '@/gate/controller';
import * as media from '@/media/avatars';
import * as removed from '@/post/removed';
import { loadMyProfile, myProfile } from '@/profile/store';

import { fakeAccountClient, memoryLanguageStore } from '../test-utils/gateFakes';

afterEach(() => {
  setUiLanguage('en');
  jest.restoreAllMocks();
});

describe('gate controller', () => {
  test('a build without a backend is open', () => {
    const gate = createGateController({ client: null, languageStore: memoryLanguageStore().store });
    gate.start();
    expect(gate.decision()).toEqual({ kind: 'open' });
  });

  test('the screen to open after the gate is kept until cleared', () => {
    const gate = createGateController({ client: null, languageStore: memoryLanguageStore().store });
    expect(gate.resume()).toBeNull();
    gate.rememberResume('/post/123');
    expect(gate.resume()).toBe('/post/123');
    gate.rememberResume('/post/456');
    expect(gate.resume()).toBe('/post/456');
    gate.clearResume();
    expect(gate.resume()).toBeNull();
  });

  test('a first visit starts with the language, then sign-in', async () => {
    const fake = fakeAccountClient({ signedIn: false });
    const lang = memoryLanguageStore();
    const gate = createGateController({ client: fake.client, languageStore: lang.store });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/language' }));
    setUiLanguage('fr');
    gate.chooseLanguage();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });
    expect(lang.saved()).toBe('fr');
  });

  test('the language chosen before sign-up is saved to the account', async () => {
    const fake = fakeAccountClient({ signedIn: false, state: 'pending_age' });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('lou').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    expect(uiLanguage()).toBe('lou');
    fake.setSignedIn(true);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/age' }));
    await waitFor(() => expect(fake.account.uiLanguage).toBe('lou'));
  });

  test('signing in on a new phone restores the saved language', async () => {
    const fake = fakeAccountClient({ signedIn: false, uiLanguage: 'fr' });
    const lang = memoryLanguageStore('en');
    const gate = createGateController({ client: fake.client, languageStore: lang.store });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    fake.setSignedIn(true);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    await waitFor(() => expect(uiLanguage()).toBe('fr'));
    expect(lang.saved()).toBe('fr');
    expect(fake.calls.filter(([name]) => name === 'save_ui_language')).toEqual([]);
  });

  test('changing the language later saves it to the account', async () => {
    const fake = fakeAccountClient({ uiLanguage: 'en' });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    setUiLanguage('lou');
    await waitFor(() => expect(fake.account.uiLanguage).toBe('lou'));
  });

  test('a restarted app resumes at the step the account is on', async () => {
    const fake = fakeAccountClient({ state: 'pending_invite' });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/invite' }));
  });

  test('each step moves on after a refresh, and a new rules version asks again', async () => {
    const fake = fakeAccountClient({ state: 'pending_rules' });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/rules' }));
    fake.account.state = 'active';
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'app' });
    fake.account.rulesVersionDue = 2;
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/rules?again=1' });
  });

  test('the emailed code that is out is forgotten at sign-in and sign-out, not when the app starts', async () => {
    const forgetSentCode = jest.fn();
    const fake = fakeAccountClient({ signedIn: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
      forgetSentCode,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    // What auth-js reports at the start on a phone with no session.
    fake.setSignedIn(false);
    expect(forgetSentCode).not.toHaveBeenCalled();
    fake.setSignedIn(true);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    expect(forgetSentCode).toHaveBeenCalledTimes(1);
    fake.setSignedIn(false);
    expect(forgetSentCode).toHaveBeenCalledTimes(2);
  });

  test('a sign-in is told once; a kept session, a renewed one and a sign-out are none', async () => {
    const fake = fakeAccountClient({ signedIn: true });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    expect(gate.takeSignIn()).toBe(false);
    fake.setSignedIn(true);
    expect(gate.takeSignIn()).toBe(false);

    fake.setSignedIn(false);
    expect(gate.takeSignIn()).toBe(false);
    fake.setSignedIn(true);
    expect(gate.takeSignIn()).toBe(true);
    expect(gate.takeSignIn()).toBe(false);
    // Another account, with no sign-out between.
    fake.setSignedIn(true, 'acct-2');
    expect(gate.takeSignIn()).toBe(true);

    // Signed in and out before anyone asked.
    fake.setSignedIn(false);
    fake.setSignedIn(true);
    fake.setSignedIn(false);
    expect(gate.takeSignIn()).toBe(false);
  });

  test('signing out goes back to sign-in and forgets the photos, drafts and posts deleted', async () => {
    const clear = jest.spyOn(media, 'clearAvatarCache');
    const forget = jest.spyOn(removed, 'clearRemovedPosts');
    const forgetAccount = jest.fn();
    const fake = fakeAccountClient();
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
      forgetAccount,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    expect(clear).not.toHaveBeenCalled();
    expect(forgetAccount).not.toHaveBeenCalled();
    fake.setSignedIn(false);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    expect(clear).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(forgetAccount).toHaveBeenCalledTimes(1);
  });

  test('signing out, or in as someone else, empties the stored profile', async () => {
    const fake = fakeAccountClient();
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    await loadMyProfile(fake.client);
    fake.setSignedIn(true); // A token refresh: the profile stays.
    expect(myProfile()?.actorId).toBe('actor-1');
    fake.setSignedIn(false);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    expect(myProfile()).toBeNull();

    fake.setSignedIn(true, 'acct-2');
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    await loadMyProfile(fake.client);
    expect(myProfile()).not.toBeNull();
    fake.setSignedIn(true, 'acct-3');
    expect(myProfile()).toBeNull();
  });

  test('another account signing in without a sign-out is treated as one', async () => {
    const clear = jest.spyOn(media, 'clearAvatarCache');
    const forgetAccount = jest.fn();
    const fake = fakeAccountClient({ profileDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
      forgetAccount,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' }));
    gate.finishProfile();
    fake.setSignedIn(true); // A token refresh: nothing changes.
    expect(forgetAccount).not.toHaveBeenCalled();
    const before = moment();
    hidingChanged('someone', { blocking: true }, before);
    fake.account.state = 'pending_rules';
    fake.setSignedIn(true, 'acct-2');
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/rules' }));
    expect(forgetAccount).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    // Whom the first account blocked is forgotten too.
    expect(moment().account).toBe(before.account + 1);
  });

  test('an account waiting to be deleted sees its own screen and has its drafts forgotten', async () => {
    const forgetAccount = jest.fn();
    const fake = fakeAccountClient({ state: 'deletion_pending' });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
      forgetAccount,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/deletion' }));
    expect(forgetAccount).toHaveBeenCalled();
  });

  test('an active account sees the profile step once, until it is finished', async () => {
    const fake = fakeAccountClient({ state: 'pending_rules', profileDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/rules' }));
    fake.account.state = 'active';
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' });
    gate.finishProfile();
    expect(gate.decision()).toEqual({ kind: 'app' });
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test('a finished profile goes straight to the app', async () => {
    const fake = fakeAccountClient({ profileDone: true });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  });

  test('a profile that cannot be read does not keep the account out', async () => {
    const fake = fakeAccountClient({ profileDone: null });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  });

  test('a suspended account is not asked for a profile', async () => {
    const fake = fakeAccountClient({ state: 'suspended', profileDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  });

  test('signing out and in reads the profile again', async () => {
    const fake = fakeAccountClient({ profileDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' }));
    gate.finishProfile();
    fake.setSignedIn(false);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    fake.setSignedIn(true);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' }));
  });

  test('after the profile, the suggestions step shows once, until it is finished', async () => {
    const fake = fakeAccountClient({ profileDone: false, suggestionsDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' }));
    gate.finishProfile();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/suggestions' });
    gate.finishSuggestions();
    expect(gate.decision()).toEqual({ kind: 'app' });
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test('a saved profile with suggestions still to do opens the suggestions step', async () => {
    const fake = fakeAccountClient({ suggestionsDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/suggestions' }));
  });

  test('suggestions that cannot be read do not keep the account out', async () => {
    const fake = fakeAccountClient({ suggestionsDone: null });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
  });

  test('a suspended account is not shown suggestions', async () => {
    const fake = fakeAccountClient({ state: 'suspended', suggestionsDone: false });
    const gate = createGateController({
      client: fake.client,
      languageStore: memoryLanguageStore('en').store,
    });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'app' }));
    expect(fake.calls.map(([name]) => name)).not.toContain('suggestions_due');
  });
});
