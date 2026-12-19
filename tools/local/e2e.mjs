#!/usr/bin/env node
// Signs up a new account on a running local stack, the way the app does:
// email code from the local mail catcher, age check, LOCAL-INVITE, rules,
// profile name, then the seeded suggestions.
// CI job `local-stack` runs it after `supabase start`; it also works on your
// machine after `npm run local:start`.
import { createClient } from '@supabase/supabase-js';

const API = process.env.LOCAL_API_URL ?? 'http://127.0.0.1:54321';
const KEY = process.env.LOCAL_PUBLISHABLE_KEY;
const MAIL = process.env.LOCAL_MAIL_URL ?? 'http://127.0.0.1:54324';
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

async function json(url) {
  const res = await fetch(url);
  return res.ok ? res.json() : null;
}

// The local stack's mail catcher is Mailpit on current CLIs, Inbucket on older ones.
async function readCode() {
  for (let i = 0; i < 30; i += 1) {
    const found = await json(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const id = found?.messages?.[0]?.ID;
    if (id) {
      const msg = await json(`${MAIL}/api/v1/message/${id}`);
      const code = /\b(\d{6})\b/.exec(`${msg?.Text ?? ''} ${msg?.HTML ?? ''}`)?.[1];
      if (code) return code;
    }
    const box = email.split('@')[0];
    const list = await json(`${MAIL}/api/v1/mailbox/${box}`);
    if (Array.isArray(list) && list.length > 0) {
      const msg = await json(`${MAIL}/api/v1/mailbox/${box}/${list[list.length - 1].id}`);
      const code = /\b(\d{6})\b/.exec(`${msg?.body?.text ?? ''} ${msg?.body?.html ?? ''}`)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`No sign-in email for ${email} at ${MAIL}`);
}

const methods = await call('list_sign_in_methods');
check(
  JSON.stringify(methods.map((m) => m.id)) === '["email"]',
  'only the email code shows on the local stack',
);

const sent = await db.auth.signInWithOtp({ email });
if (sent.error) throw new Error(`signInWithOtp: ${sent.error.message}`);
const code = await readCode();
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
