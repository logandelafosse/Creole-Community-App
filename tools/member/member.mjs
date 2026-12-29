#!/usr/bin/env node
// Uses the real app like a member: the web app in a phone-sized browser, against the whole local
// Supabase stack, with its server functions and timed jobs. `npm run member` prints how.
//
// It needs Docker and a Chromium for Playwright (`npx playwright install chromium`, or
// CHROMIUM_PATH). One runs at a time on a machine, because the stack's ports are fixed.
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import { readCode } from '../local/mail.mjs';
import { CLI_VERSION, appEnv } from '../local/stack-lib.mjs';
import { launch } from './browser.mjs';
import { CAST, VERBS, usage } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(os.tmpdir(), 'kv-member');
const file = (name) => path.join(STATE, name);
const CRON_SECRET = 'local-cron-secret';
const PROJECT = 'creole-community-app';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(command, args, options = {}) {
  const res = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (res.status !== 0) {
    fail(
      `${command} ${args.slice(0, 4).join(' ')} failed.\n${(res.stderr || res.stdout || '').slice(-2000)}`,
    );
  }
  return res.stdout;
}

/** Whether the Supabase CLI could do it. */
const could = (app, args) =>
  spawnSync('npx', ['--yes', `supabase@${CLI_VERSION}`, ...args], { cwd: app }).status === 0;
const supabase = (app, args) =>
  run('npx', ['--yes', `supabase@${CLI_VERSION}`, ...args], { cwd: app });

function sql(query) {
  return run('docker', [
    ...['exec', '-i', `supabase_db_${PROJECT}`, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'],
    ...['-P', 'pager=off', '-c', query],
  ]);
}

function state(name) {
  return existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : null;
}

/** Notes what runs right away, so that stop finds it even when start fails halfway. */
function note(patch) {
  writeFileSync(file('run.json'), JSON.stringify({ ...state('run.json'), ...patch }));
}

async function phone(body) {
  const ready = state('phone.json');
  if (!ready) return null;
  return fetch(`http://127.0.0.1:${ready.port}`, {
    method: 'POST',
    body: JSON.stringify(body),
  }).catch(() => null);
}

/** Starts a program that goes on after this one ends, with its output in a file. */
function leave(command, args, log, cwd) {
  const out = openSync(file(log), 'w');
  const child = spawn(command, args, { cwd, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return child.pid;
}

/** The server functions, as the hosted project runs them. */
async function functions(app, api) {
  writeFileSync(file('functions.env'), `KV_CRON_SECRET=${CRON_SECRET}\nKV_ENVIRONMENT=local\n`);
  const serve = () => {
    const served = leave(
      'npx',
      [
        '--yes',
        `supabase@${CLI_VERSION}`,
        'functions',
        'serve',
        '--env-file',
        file('functions.env'),
      ],
      'functions.log',
      app,
    );
    note({ served });
    return served;
  };
  const answers = async (tries) => {
    for (let i = 0; i < tries; i++) {
      const res = await fetch(`${api}/functions/v1/ping`, { method: 'POST' }).catch(() => null);
      // 401 is the function's own answer to a stranger.
      if (res?.status === 401) return true;
      await pause(3_000);
    }
    return false;
  };
  const pid = serve();
  if (await answers(30)) return true;
  // Behind a proxy with a certificate of its own, as in a cloud session, the runner can't fetch
  // its packages until its image has that certificate.
  const ca = process.env.NODE_EXTRA_CA_CERTS;
  if (!ca || !/UnknownIssuer/.test(readFileSync(file('functions.log'), 'utf8'))) return false;
  const image = run('docker', [
    ...['inspect', '--format', '{{.Config.Image}}', `supabase_edge_runtime_${PROJECT}`],
  ]).trim();
  end(pid, 'functions serve');
  const folder = file('image');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'ca.crt'), readFileSync(ca));
  writeFileSync(
    path.join(folder, 'Dockerfile'),
    `FROM ${image}\nCOPY ca.crt /ca.crt\nENV DENO_TLS_CA_STORE=system SSL_CERT_FILE=/ca.crt\n`,
  );
  run('docker', ['build', '-q', '-t', image, folder]);
  console.log(`  Put the certificate of NODE_EXTRA_CA_CERTS into ${image} on this machine.`);
  serve();
  return answers(30);
}

/**
 * Signs people in, and first up where they aren't members yet, through the same calls as the app.
 * `list` holds { who: { name, role } }.
 */
async function people(env, list) {
  const sessions = state('sessions.json') ?? {};
  for (const [who, { name, role }] of Object.entries(list)) {
    const email = `${who}@example.com`;
    const kept = {};
    const db = createClient(
      env.EXPO_PUBLIC_SUPABASE_URL,
      env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      {
        db: { schema: 'api' },
        auth: {
          flowType: 'pkce',
          autoRefreshToken: false,
          storage: {
            getItem: (key) => kept[key] ?? null,
            setItem: (key, value) => void (kept[key] = value),
            removeItem: (key) => void delete kept[key],
          },
        },
      },
    );
    const call = async (fn, args) => {
      const { data, error } = await db.rpc(fn, args);
      if (error) fail(`${who}: ${fn}: ${error.message}`);
      return Array.isArray(data) ? data[0] : data;
    };
    const sent = await db.auth.signInWithOtp({ email });
    if (sent.error) fail(`${who}: ${sent.error.message}`);
    const code = await readCode(email);
    const signedIn = await db.auth.verifyOtp({ email, token: code, type: 'email' });
    if (signedIn.error) fail(`${who}: ${signedIn.error.message}`);
    if ((await call('get_gate')).state === 'pending_age') {
      await call('submit_age_check', { birth_month: 4, birth_year: 1990 });
      await call('redeem_invite', { code: 'LOCAL-INVITE' });
      const { version } = await call('get_rules', { lang: 'en' });
      await call('accept_rules', { version });
      await call('update_my_profile', { patch: { display_name: name } });
      await call('finish_suggestions');
      if (role) {
        sql(`insert into identity.roles (account_id, role)
             select id, '${role}' from auth.users where email = '${email}' on conflict do nothing`);
      }
    }
    sessions[who] = kept;
  }
  writeFileSync(file('sessions.json'), JSON.stringify(sessions));
}

/** Ends a program that this tool started. `is` is part of its command: the number may be another's by now. */
function end(pid, is) {
  const { stdout } = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (!stdout?.includes(is)) return;
  try {
    // The group, so that what it started ends too.
    process.kill(-pid);
  } catch {
    // It had ended already.
  }
}

const version = (app) => run('git', ['log', '-1', '--format=%h %s'], { cwd: app }).trim();

async function start(args) {
  const at = args.indexOf('--app');
  const app = path.resolve(at === -1 ? path.join(here, '../..') : args[at + 1]);
  const running = state('run.json');
  if (running && running.app !== app) fail(`It already runs for ${running.app}. Run stop first.`);
  if (spawnSync('docker', ['info']).status !== 0) {
    fail(
      "Docker isn't running. In a cloud session, start it with: (setsid dockerd > /tmp/dockerd.log 2>&1 &)",
    );
  }
  const trial = await launch().catch((e) =>
    fail(
      `There is no browser to use. Run npx playwright install chromium, or see "In a cloud session" in docs/setup/local.md.\n${e.message.split('\n')[0]}`,
    ),
  );
  await trial.close();
  // A borrowed node_modules leads to the packages of the checkout it came from.
  const kernel = path.join(app, 'node_modules/@kv/kernel');
  if (
    !existsSync(kernel) ||
    realpathSync(kernel) !== realpathSync(path.join(app, 'packages/kernel'))
  ) {
    fail(`Run npm ci in ${app} first: its node_modules isn't its own.`);
  }
  await stop(false);
  mkdirSync(STATE, { recursive: true });
  // A stack that was there before is somebody else's, and stop leaves it.
  const up = run('docker', ['ps', '--format', '{{.Names}}']).includes(`supabase_db_${PROJECT}`);
  const theirs = running ? Boolean(running.theirs) : up;
  writeFileSync(file('run.json'), JSON.stringify({ app, theirs }));

  console.log(`1 of 4: the server, from ${version(app)}`);
  supabase(app, [
    'start',
    '-x',
    'studio,imgproxy,edge-runtime,logflare,vector,postgres-meta,supavisor',
  ]);
  // The start alone leaves a database that was there as it is, without the checkout's new migrations.
  if (args.includes('--fresh')) supabase(app, ['db', 'reset']);
  else if (!could(app, ['migration', 'up', '--local'])) {
    fail("The database doesn't fit this checkout's migrations. Run start --fresh for a new one.");
  }
  const env = appEnv(JSON.parse(supabase(app, ['status', '-o', 'json'])));

  console.log('2 of 4: the server functions and timed jobs');
  const served = await functions(app, env.EXPO_PUBLIC_SUPABASE_URL);
  if (served) {
    sql(`delete from vault.secrets where name in ('kv_functions_url', 'kv_cron_secret');
         select vault.create_secret('http://kong:8000/functions/v1', 'kv_functions_url'),
                vault.create_secret('${CRON_SECRET}', 'kv_cron_secret')`);
  } else {
    console.log(`  They don't start, so notifications won't arrive. See ${file('functions.log')}`);
  }

  console.log('3 of 4: the app');
  const web = file('web');
  rmSync(web, { recursive: true, force: true });
  run('npx', ['expo', 'export', '-p', 'web', '--output-dir', web], {
    cwd: path.join(app, 'apps/mobile'),
    env: {
      ...process.env,
      // What is set here wins over the shell and over every env file, so that the app can't be built
      // for a hosted project.
      EXPO_PUBLIC_FAKE_ACCOUNT: '0',
      EXPO_PUBLIC_SENTRY_DSN: '',
      ...env,
      EXPO_NO_TELEMETRY: '1',
      CI: '1',
    },
  });

  console.log('4 of 4: the people');
  rmSync(file('sessions.json'), { force: true });
  await people(env, CAST);
  const shots = path.join(app, '.local/member');
  writeFileSync(
    file('config.json'),
    JSON.stringify({ web, shots, sessions: file('sessions.json'), ready: file('phone.json') }),
  );
  rmSync(file('phone.json'), { force: true });
  const pid = leave(
    process.execPath,
    [path.join(here, 'phone.mjs'), file('config.json')],
    'phone.log',
  );
  for (let i = 0; i < 40 && !existsSync(file('phone.json')); i++) await pause(500);
  note({ env, version: version(app), pid });
  if (!(await phone({}))) {
    fail(`The browser didn't start:\n${readFileSync(file('phone.log'), 'utf8').slice(0, 1500)}`);
  }
  console.log('Ready. Try: npm run member -- ann open /home');
}

async function stop(all = true) {
  const running = state('run.json');
  await phone({ verb: 'stop' });
  if (running?.served) end(running.served, 'functions serve');
  if (!all) return;
  if (running && !running.theirs) supabase(running.app, ['stop']);
  rmSync(STATE, { recursive: true, force: true });
  console.log(
    running?.theirs
      ? 'Stopped. The stack that was there before goes on.'
      : 'Stopped. The database keeps its data until start --fresh.',
  );
}

/** Makes one more person, so that two testers can work side by side. */
async function join(who, role) {
  const running = state('run.json');
  if (!running?.env) fail("It isn't running. Start it with: npm run member -- start");
  if (!/^[a-z][a-z0-9-]*$/.test(who ?? '') || (role && !['moderator', 'admin'].includes(role))) {
    fail('Write it as: join <who> [moderator|admin], with a name such as kim or kim-2');
  }
  const name = who.replace(
    /(^|-)(\w)/g,
    (all, dash, letter) => (dash ? ' ' : '') + letter.toUpperCase(),
  );
  await people(running.env, { [who]: { name: `${name} Tester`, role } });
  console.log(
    `${name} Tester is ${role ? `a ${role}`.replace('a a', 'an a') : 'a member'}, signed in as ${who}.`,
  );
}

async function doctor() {
  const running = state('run.json');
  if (!running) fail("It isn't running. Start it with: npm run member -- start");
  const now = version(running.app);
  const functionsUp = await fetch('http://127.0.0.1:54321/functions/v1/ping', { method: 'POST' })
    .then((r) => r.status === 401)
    .catch(() => false);
  const checks = [
    [Boolean(await phone({})), 'the browser answers'],
    [
      spawnSync('docker', ['exec', `supabase_db_${PROJECT}`, 'pg_isready']).status === 0,
      'the database answers',
    ],
    [functionsUp, 'the server functions answer'],
    [
      running.version === now,
      `the app is built from the newest commit (${running.version ?? 'none'})`,
    ],
  ];
  for (const [ok, what] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (checks.some(([ok]) => !ok)) process.exit(1);
}

const [first, verb, ...args] = process.argv.slice(2);
if (!first || first === 'help') console.log(usage());
else if (first === 'start') await start(process.argv.slice(3));
else if (first === 'stop') await stop();
else if (first === 'doctor') await doctor();
else if (first === 'join') await join(verb, args[0]);
else if (first === 'sql') console.log(sql(verb));
else if (first === 'code') console.log(await readCode(verb));
else if (first === 'deliver') {
  sql('select kernel.dispatch_tick()');
  await pause(4_000);
  console.log('Delivered what was waiting.');
} else {
  if (!VERBS[verb]) fail(`"${verb ?? ''}" isn't something a person can do. Run: npm run member`);
  if (args.length < VERBS[verb].needs) fail(`Write it as: ${VERBS[verb].use}`);
  const res = await phone({ who: first, verb, args });
  if (!res) fail("It isn't running. Start it with: npm run member -- start");
  console.log(await res.text());
  if (!res.ok) process.exit(1);
}
