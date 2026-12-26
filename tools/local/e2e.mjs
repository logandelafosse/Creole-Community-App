#!/usr/bin/env node
// Signs up a new account on a running local stack, the way the app does:
// email code from the local mail catcher, age check, LOCAL-INVITE, rules,
// profile name, then the seeded suggestions.
// CI job `local-stack` runs it after `supabase start`; it also works on your
// machine after `npm run local:start`.
import { createClient } from '@supabase/supabase-js';

import { readCode } from './mail.mjs';

const API = process.env.LOCAL_API_URL ?? 'http://127.0.0.1:54321';
const KEY = process.env.LOCAL_PUBLISHABLE_KEY;
if (!KEY) throw new Error('Set LOCAL_PUBLISHABLE_KEY (from `supabase status`).');

const email = `local-e2e-${Date.now()}@example.com`;
const db = createClient(API, KEY, { db: { schema: 'api' }, auth: { persistSession: false } });

function check(cond, message) {
  if (!cond) throw new Error(message);
  console.log(`ok - ${message}`);
}

async function call(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

const methods = await call('list_sign_in_methods');
check(
  JSON.stringify(methods.map((m) => m.id)) === '["email"]',
  'only the email code shows on the local stack',
);

const sent = await db.auth.signInWithOtp({ email });
if (sent.error) throw new Error(`signInWithOtp: ${sent.error.message}`);
const code = await readCode(email);
check(code.length === 6, 'a six-digit code arrived in the mail catcher');

const verified = await db.auth.verifyOtp({ email, token: code, type: 'email' });
check(!verified.error && verified.data.session, 'the code signs in');

let gate = (await call('get_gate'))[0];
check(gate.state === 'pending_age', 'a new account starts at the age check');

check(
  (await call('submit_age_check', { birth_month: 4, birth_year: 1990 })) === 'pending_invite',
  'an adult moves on to the invite step',
);

const redeemed = (await call('redeem_invite', { code: 'LOCAL-INVITE' }))[0];
check(redeemed.state === 'pending_rules', 'the seeded invite code works');

const rules = (await call('get_rules', { lang: 'en' }))[0];
check(rules.version >= 1, 'rules are published');
check(
  (await call('accept_rules', { version: rules.version })) === 'active',
  'accepting the rules makes the account active',
);

gate = (await call('get_gate'))[0];
check(gate.state === 'active', 'the gate opens');

// The app's own steps after the gate, as .maestro/gate.yaml walks them: a
// profile with only a name (K36), then the suggestions seeded by 0061 (K99),
// skipped.
await call('update_my_profile', { patch: { display_name: 'Local Tester' } });
check((await call('suggestions_due')) === true, 'the suggestions step is due');
const suggested = (await call('get_suggestions')).map((s) => `${s.kind}:${s.name}`);
check(
  JSON.stringify(suggested) ===
    JSON.stringify(['actor:Jou Jòrdi', 'actor:Chinbo', 'group:Music', 'group:Louisiana History']),
  'the seeded suggestions show in order',
);
await call('finish_suggestions');
check((await call('suggestions_due')) === false, 'Skip finishes the suggestions step');
await db.auth.signOut();

// The app has no passwords (0140): an address first signed up with one signs in
// by the emailed code, and the password opens nothing before or after that.
const other = `local-e2e-code-only-${Date.now()}@example.com`;
const password = `local-${crypto.randomUUID()}`;
const signedUp = await db.auth.signUp({ email: other, password });
if (signedUp.error) throw new Error(`signUp: ${signedUp.error.message}`);
const byCode = await db.auth.verifyOtp({
  email: other,
  token: await readCode(other),
  type: 'email',
});
check(
  !byCode.error && byCode.data.session,
  'an address signed up with a password signs in by code',
);
const setAgain = await db.auth.updateUser({ password: `${password}-2` });
check(!setAgain.error, 'the sign-in service takes a new password');
for (const tried of [password, `${password}-2`]) {
  const { data, error } = await db.auth.signInWithPassword({ email: other, password: tried });
  check(!data.session && error?.code === 'invalid_credentials', 'a password does not sign in');
}
await db.auth.signOut();
