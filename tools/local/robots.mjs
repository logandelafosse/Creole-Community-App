#!/usr/bin/env node
// Runs the robot check (supabase/functions/robot-check) against a running local stack, with
// the same code and the same outside calls as on the server. Then breaks Home, and then
// blocking, on purpose, and expects the check to name what broke.
// CI job `local-stack` runs it; it also works on your machine after `npm run local:start`,
// with LOCAL_STATUS set to the output of `supabase status -o json`. Needs psql.
import { spawnSync } from 'node:child_process';

import { makeAdapter } from '../../supabase/functions/robot-check/adapter.ts';
import { robotDeps } from '../../supabase/functions/robot-check/deps.ts';
import { handle } from '../../supabase/functions/robot-check/handler.ts';
import { serviceClient } from '../../supabase/functions/_shared/service.ts';

const status = JSON.parse(process.env.LOCAL_STATUS ?? '{}');
const DB = status.DB_URL;
if (!DB) throw new Error('Set LOCAL_STATUS (the output of `supabase status -o json`).');

const values = {
  SUPABASE_URL: status.API_URL,
  SUPABASE_ANON_KEY: status.ANON_KEY ?? status.PUBLISHABLE_KEY,
  SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY ?? status.SECRET_KEY,
  KV_ENVIRONMENT: 'dev',
  // Nothing is sent: the fetch below keeps it.
  KV_SENTRY_DSN: 'https://abc123@sentry.invalid/1',
};
const env = { get: (name) => values[name] };

function check(cond, message) {
  if (!cond) throw new Error(message);
  console.log(`ok - ${message}`);
}

function sql(text) {
  const res = spawnSync('psql', [DB, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return res.stdout.trim();
}

const client = serviceClient(env);
const sent = [];
const lines = [];
const adapter = makeAdapter({
  ...robotDeps(env, client, (...line) => lines.push(JSON.stringify(line))),
  fetch: (_url, init) => {
    sent.push(String(init.body));
    return Promise.resolve(new Response('{}'));
  },
});

async function run() {
  const from = performance.now();
  const done = await handle(null, adapter);
  const ms = Math.round(performance.now() - from);
  console.log(`     ${JSON.stringify(done)} in ${ms} ms`);
  return done;
}
const stories = async () => (await run()).value?.stories ?? {};
const health = (key) =>
  sql(`select status from api.health_checks() where check_key = 'job_robot_${key}'`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ALL_OK = { sign_in: 'ok', home: 'ok', block: 'ok' };

check(same((await run()).value, { enabled: false }), 'nothing happens while the robots are off');
check(sql('select count(*) from identity.robots') === '0', 'and there are none');

sql('select ops.switch_robot(true)');
check(same(await stories(), ALL_OK), 'switched on, the first run makes the robots and they get in');
check(
  sql("select string_agg(job, ',' order by job) from identity.robots") === 'keeper,reader,writer',
  'three robots',
);
check(same(await stories(), ALL_OK), 'the next run uses the same three');
check(sql('select count(*) from identity.robots') === '3', 'and makes no more');
check(
  sql(`select count(*) from content.posts p join identity.robots r using (account_id)`) === '1',
  'with one post that stays',
);
check(
  sql(`select count(*) from graph.blocks b join actors.actors a on a.actor_id = b.blocker_actor_id
       join identity.robots r using (account_id)`) === '0',
  'no block is left',
);
check(
  sql('select count(*) from auth.sessions s join identity.robots r on r.account_id = s.user_id') ===
    '0',
  'and no robot stays signed in',
);

// The one-time sign-in must open nothing but a robot.
const member = await client.auth.admin.createUser({
  email: `local-member-${Date.now()}@example.com`,
  email_confirm: true,
});
check(!member.error, 'fixture: an account that is not a robot');
const refused = await adapter.signIn({ account_id: member.data.user.id, actor_id: '' });
check(!refused.ok && refused.code === 'forbidden', 'another account is refused');
check(
  sql(`select count(*) from auth.sessions where user_id = '${member.data.user.id}'`) === '0',
  'and gets no session',
);

// Home broken: the app's role may no longer read it.
sql('revoke execute on function api.get_timeline(text, uuid, text) from authenticated');
const broken = await stories();
check(broken.home === 'load:forbidden', 'Home broken on purpose: the check says it is Home');
check(broken.sign_in === 'ok' && broken.block === 'ok', 'and only Home');
check(health('home') === 'warn', 'one failure waits for the next run');
await run();
check(health('home') === 'fail', 'two in a row is an alert');
sql('grant execute on function api.get_timeline(text, uuid, text) to authenticated');
check(same(await stories(), ALL_OK), 'Home mended');
check(health('home') === 'pass', 'and the alert is over');

// Blocking broken: it says yes and keeps nothing.
sql(`create function graph.lose() returns trigger language plpgsql as 'begin return null; end';
     create trigger lose before insert on graph.blocks for each row execute function graph.lose()`);
check((await stories()).block === 'check:leak', 'a block that hides nothing is found');
check(health('leak') === 'fail', 'and is an alert the first time');
sql('drop trigger lose on graph.blocks; drop function graph.lose()');
check(same(await stories(), ALL_OK), 'blocking mended');
check(health('leak') === 'pass', 'and the alert is over');

// What leaves for Sentry and the log: words from the list, and nobody's anything.
const out = [...sent, ...lines].join('\n');
check(sent.length === 7 && out.includes('"value":"block"'), 'each run that tried sent its numbers');
const ids = sql(`select account_id from identity.robots union all select actor_id from actors.actors
                 union all select post_id from content.posts`).split('\n');
check(
  !out.includes('@robots.invalid') && !ids.some((id) => out.includes(id)),
  'with no address and no id in them or in the log',
);
sql('select ops.switch_robot(false)');
