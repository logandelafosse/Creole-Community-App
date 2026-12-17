import { updateMyProfile, draftOf } from '@kv/actors';
import {
  acceptRules,
  getRules,
  redeemInvite,
  requestEmailCode,
  submitAgeCheck,
  verifyEmailCode,
} from '@kv/identity';
import { getTimeline } from '@kv/feed';
import { setUiLanguage } from '@kv/localization';
import { waitFor } from '@testing-library/react-native';

import {
  createFakeAccountClient,
  FAKE_ACCOUNT_CLIENT_MARKER,
  FAKE_EMAIL_CODE,
  FAKE_INVITE_CODE,
} from '@/fakeAccount';
import { createGateController } from '@/gate/controller';

import { memoryLanguageStore } from '../test-utils/gateFakes';

afterEach(() => {
  setUiLanguage('en');
  delete process.env.EXPO_PUBLIC_FAKE_ACCOUNT;
});

const NOW = () => new Date(2026, 11, 15);

describe('fake account client', () => {
  test('walks one account through the gate the way the device flow does', async () => {
    const client = createFakeAccountClient(NOW);
    const gate = createGateController({ client, languageStore: memoryLanguageStore().store });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/language' }));
    gate.chooseLanguage();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });

    const sent = await requestEmailCode(client, 'tester@example.com');
    if (!sent.ok) throw new Error(sent.code);
    expect((await verifyEmailCode(client, sent.value.email, '123456', sent.value.sentAt)).ok).toBe(
      false,
    );
    await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/age' }));

    expect(await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown')).toEqual({
      ok: true,
      value: 'pending_invite',
    });
    expect(await redeemInvite(client, 'WRONG')).toEqual({ ok: false, code: 'invite_invalid' });
    expect(await redeemInvite(client, FAKE_INVITE_CODE)).toEqual({
      ok: true,
      value: 'pending_rules',
    });
    const rules = await getRules(client, 'en');
    if (!rules.ok) throw new Error(rules.code);
    expect(await acceptRules(client, rules.value.version)).toEqual({ ok: true, value: 'active' });
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' });

    const saved = await updateMyProfile(client, null, { ...draftOf(null), displayName: 'Tester' });
    expect(saved).toEqual({ ok: true, value: expect.objectContaining({ displayName: 'Tester' }) });
    gate.finishProfile();
    expect(gate.decision()).toEqual({ kind: 'app' });
  });

  test('someone under 18 is closed out; the birthday month counts as 18', async () => {
    const client = createFakeAccountClient(NOW);
    const young = createFakeAccountClient(NOW);
    for (const c of [client, young]) {
      const sent = await requestEmailCode(c, 'tester@example.com');
      if (sent.ok) await verifyEmailCode(c, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    }
    expect(await submitAgeCheck(client, { year: 2008, month: 12 }, 'unknown')).toEqual({
      ok: true,
      value: 'pending_invite',
    });
    expect(await submitAgeCheck(young, { year: 2009, month: 1 }, 'unknown')).toEqual({
      ok: true,
      value: 'age_ineligible',
    });
  });

  test('gives an active account a few sample posts on Everyone and none on Following', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    expect(await getTimeline(client, 'everyone')).toEqual({ ok: false, code: 'not_active' });
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);
    const everyone = await getTimeline(client, 'everyone');
    if (!everyone.ok) throw new Error(everyone.code);
    expect(everyone.value.items.map((i) => i.author.kind)).toEqual(['member', 'page', 'member']);
    expect(await getTimeline(client, 'following')).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
  });

  test('refuses account calls before sign-in', async () => {
    const client = createFakeAccountClient(NOW);
    expect(await client.rpc('get_gate', {})).toEqual({ ok: false, code: 'unauthenticated' });
  });

  test('only a build with the flag uses it', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getClient } = require('@/session') as typeof import('@/session');
      expect(getClient()).toBeNull();
    });
    process.env.EXPO_PUBLIC_FAKE_ACCOUNT = '1';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getClient } = require('@/session') as typeof import('@/session');
      expect(getClient()).toHaveProperty(FAKE_ACCOUNT_CLIENT_MARKER, true);
    });
  });
});
