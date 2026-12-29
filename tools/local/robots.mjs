#!/usr/bin/env node
// Runs the robot check (supabase/functions/robot-check) against a running local stack, with
// the function's own code and outside calls, in Node. Then breaks Home, blocking, commenting,
// photos, going to events, reports and joining on purpose, one at a time, and expects the check to name what broke.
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

const QUICK = ['sign_in', 'home', 'block'];
const WRITING = ['post', 'photo', 'comment', 'message'];
const TOGETHER = ['going', 'report', 'join_group'];
let tried = 0;

async function run(wanted = QUICK) {
  const from = performance.now();
  const done = await handle(wanted, adapter);
  if (done.value?.stories) tried += 1;
  const ms = Math.round(performance.now() - from);
  console.log(`     ${JSON.stringify(done)} in ${ms} ms`);
  return done;
}
const stories = async (wanted) => (await run(wanted)).value?.stories ?? {};
const health = (key) =>
  sql(`select status from api.health_checks() where check_key = 'job_robot_${key}'`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ALL_OK = { sign_in: 'ok', home: 'ok', block: 'ok' };

check(same((await run()).value, { enabled: false }), 'nothing happens while the robots are off');
check(sql('select count(*) from identity.robots') === '0', 'and there are none');

sql('select ops.robots_every(15)');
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

// The four that write. Tried last, so that what they leave behind disturbs nothing above.
const WRITTEN = Object.fromEntries(['sign_in', ...WRITING].map((story) => [story, 'ok']));
check(same(await stories(WRITING), WRITTEN), 'a post, a photo, a comment and a message arrive');
check(
  sql(`select count(*) from content.posts p join identity.robots r using (account_id)
       where p.state <> 'deleted'`) === '1' &&
    sql(`select count(*) from content.comments c join identity.robots r using (account_id)
         where c.state <> 'deleted'`) === '0',
  'and only the post that stays is left to see',
);
check(health('photo') === 'pass', 'each has a check of its own');

sql('revoke execute on function api.add_comment(uuid, text, uuid, uuid) from authenticated');
const mute = await stories(WRITING);
check(same(mute, { ...WRITTEN, comment: 'make:forbidden' }), 'comments broken: only they fail');
check(health('comment') === 'warn', 'one failure waits for the next try');
sql('grant execute on function api.add_comment(uuid, text, uuid, uuid) to authenticated');

sql(`create policy local_no_photos on storage.objects as restrictive for select to authenticated
     using (bucket_id <> 'posts' or owner_id = auth.uid()::text)`);
const dark = await stories(WRITING);
check(same(dark, { ...WRITTEN, photo: 'open:not_seen' }), 'a photo that nobody can open is found');
sql('drop policy local_no_photos on storage.objects');
check(same(await stories(WRITING), WRITTEN), 'both mended');

// What they do together. A new account may post 10 times a day, which the tries above used up.
sql(`update kernel.config set value = '{"count": 50, "period_seconds": 86400}'
     where key = 'moderation.limit_post_new'`);
const DONE = Object.fromEntries(['sign_in', ...TOGETHER].map((story) => [story, 'ok']));
const members = () =>
  sql(`select string_agg(m.role, ' ' order by m.role) from groups.memberships m
       join groups.robot_groups g using (group_id)`);
check(same(await stories(TOGETHER), DONE), 'an event, a report and a request to join work');
check(members() === 'member member owner', 'and all three are in the group after');
check(
  sql("select string_agg(state, ',') from moderation.cases where robot") === 'resolved',
  'the report is decided',
);

for (const [broken, story, code] of [
  ['set_going(uuid, boolean)', 'going', 'go:forbidden'],
  ['report(text, uuid, text, text)', 'report', 'report:forbidden'],
  ['decide_join_request(uuid, boolean)', 'join_group', 'let_in:forbidden'],
]) {
  sql(`revoke execute on function api.${broken} from authenticated`);
  check(
    same(await stories(TOGETHER), { ...DONE, [story]: code }),
    `${story} broken: only it fails`,
  );
  sql(`grant execute on function api.${broken} to authenticated`);
}
check(members() === 'member owner', 'the reader was left outside the group');
check(same(await stories(), ALL_OK), 'the next run puts it back, so blocking can still be tried');
check(same(await stories(TOGETHER), DONE), 'all three mended');

const robotsOwn = `select (select count(*) from events.events) || ' '
  || (select count(*) from messaging.messages) || ' '
  || (select count(*) from content.comments c join identity.robots r using (account_id)) || ' '
  || (select count(*) from content.posts p join identity.robots r using (account_id))`;
sql(`update messaging.messages set created_at = now() - interval '1 day';
     update events.events set created_at = now() - interval '1 day';
     update content.comments set created_at = now() - interval '1 day';
     update content.posts set created_at = created_at - interval '1 day'`);
await adapter.tidy();
check(sql(robotsOwn) === '0 0 0 1', 'a day later all of it is gone but that post');

// What leaves for Sentry and the log: words from the list, and nobody's anything.
const out = [...sent, ...lines].join('\n');
check(
  sent.length === tried && out.includes('"value":"block"'),
  'each run that tried sent its numbers',
);
const ids = sql(`select account_id from identity.robots union all select actor_id from actors.actors
                 union all select post_id from content.posts`).split('\n');
check(
  !out.includes('@robots.invalid') && !ids.some((id) => out.includes(id)),
  'with no address and no id in them or in the log',
);
sql('select ops.robots_every(0)');
