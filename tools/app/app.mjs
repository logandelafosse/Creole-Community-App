#!/usr/bin/env node
// Runs or builds the app against the dev or the live database, with no env file
// to edit. See docs/deployment.md, "Switch between dev and live".
//
//   npm run dev [-- <expo start options>]        run it on dev, in Expo Go
//   npm run live [-- <expo start options>]       run it on live
//   npm run build:dev [-- android|ios|all ...]   build Nouzòt (Dev) on Expo
//   npm run build:testflight [-- ...]            build Nouzòt (Dev) for iPhones, for TestFlight
//   npm run build:live [-- android|ios|all ...]  build the store app on Expo
//   npm run setup:keys                           once: save both keys, set Expo's environments
//
// The addresses are in apps/mobile/backends.json. The keys are in
// apps/mobile/.env.keys, which git ignores, and in Expo's environments.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

import { readExposedSchemas } from '../db/migrate-lib.mjs';
import { parseEnvFile } from '../db/pg-lib.mjs';
import {
  EAS_CLI,
  KEY_NAME,
  TARGETS,
  TESTFLIGHT,
  URL_NAME,
  alreadyGone,
  appEnv,
  buildArgs,
  envProblems,
  expoChanges,
  keyProblem,
  keyVerdict,
  keysFile,
  sameUrl,
  startArgs,
} from './app-lib.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/mobile');
const KEYS = path.join(APP, '.env.keys');
const LAST = path.join(APP, '.expo', 'last-database');
const backends = JSON.parse(readFileSync(path.join(APP, 'backends.json'), 'utf8'));

/** `check` ends with this when Expo's values are wrong; any other failure means it couldn't look. */
const WRONG = 3;

/** True from the first setting removed on Expo until all of them are right again. */
let incomplete = false;

function fail(message, status = 1) {
  console.error(`\n${message}`);
  if (incomplete) {
    console.error(
      "\nExpo's settings are incomplete now. Don't build yet. To finish, run: npm run setup:keys",
    );
  }
  process.exit(status);
}

const readEnv = (file) => (existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {});

/** Runs npx in apps/mobile. The shell's own database settings never reach it. */
function npx(args, { env = {}, quiet = false } = {}) {
  const clean = { ...process.env };
  for (const name of ['APP_VARIANT', URL_NAME, KEY_NAME]) delete clean[name];
  const res = spawnSync('npx', args, {
    cwd: APP,
    env: { ...clean, ...env },
    encoding: 'utf8',
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (res.error) fail(`Could not run npx: ${res.error.message}`);
  return {
    ok: res.status === 0,
    status: res.status,
    text: `${res.stdout ?? ''}${res.stderr ?? ''}`,
  };
}

const eas = (args, options) => npx(['--yes', EAS_CLI, ...args], options);

async function ask(question) {
  if (!process.stdin.isTTY) fail('This needs an answer. Run it yourself in a terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } catch {
    // Control+C or Control+D.
    return fail('Stopped.');
  } finally {
    rl.close();
  }
}

function savedKey(name) {
  const key = readEnv(KEYS)[TARGETS[name].savedAs];
  if (!key) {
    fail(
      `The ${name} key isn't on this computer yet. The project's owner runs: npm run setup:keys\n` +
        'Everyone else can use sample data or a local database: docs/getting-started.md',
    );
  }
  return key;
}

/** Stops when the database refuses the key or doesn't have the app's tables yet. */
async function checkReady(name, key) {
  const answer = await readExposedSchemas(backends[TARGETS[name].variant].url, key);
  if (keyVerdict(answer) === 'wrong') {
    fail(`The ${name} database refused the saved key. To save a new one, run: npm run setup:keys`);
  }
  if (answer.schemas && !answer.schemas.includes('api')) {
    fail(
      `The ${name} database isn't set up yet, so the app can't work on it. ` +
        'Apply the migrations first (docs/deployment.md, "Apply migrations").',
    );
  }
  if (answer.error) console.warn(`Could not check whether ${name} is ready: ${answer.error}`);
}

/** Live needs a typed yes, so nobody opens or builds it by accident. */
async function confirmLive(what) {
  console.log(`\nThis ${what} the LIVE database, the one members use.`);
  if ((await ask('Type live to go on: ')) !== 'live') fail('Stopped. Nothing was started.');
}

/**
 * Whether the last start used the other database. The web app keeps its version
 * (dev or live) in Metro's cache, which doesn't notice the switch.
 */
function switched(name) {
  const last = existsSync(LAST) ? readFileSync(LAST, 'utf8') : '';
  mkdirSync(path.dirname(LAST), { recursive: true });
  writeFileSync(LAST, name);
  return last !== name;
}

async function run(name, args) {
  const { variant } = TARGETS[name];
  const key = savedKey(name);
  const env = appEnv(backends[variant], variant, key);
  await checkReady(name, key);
  if (name === 'live') await confirmLive('opens the app on');
  console.log(`\nStarting the app on ${name.toUpperCase()} (${env[URL_NAME]}).\n`);
  // A setting in the shell wins over apps/mobile/.env.local, so that file can
  // keep pointing at the local stack.
  const start = startArgs(switched(name) ? ['--clear', ...args] : args);
  const res = npx(start, { env: { ...env, EXPO_PUBLIC_FAKE_ACCOUNT: '0' } });
  process.exit(res.status ?? 0);
}

/** Whether an Expo environment holds this database's values. Stops when it can't tell. */
function expoIsRight(name, environment) {
  const command = `node ../../tools/app/app.mjs check ${name}`;
  const args = ['env:exec', environment, command, '--non-interactive'];
  const res = eas(args, { quiet: true });
  if (!res.ok && res.status !== WRONG) {
    // In this mode eas says nothing about its own errors.
    fail(
      `Could not read the ${environment} settings on Expo. Check your connection, and that you ` +
        `are signed in (npx ${EAS_CLI} whoami).\n${res.text}`.trimEnd(),
    );
  }
  if (!res.ok) console.log(res.text.trim());
  return res.ok;
}

async function build(name, args, profile = TARGETS[name].profile) {
  const { environments } = TARGETS[name];
  // Building on dev works without the key on this computer; live always needs it.
  const key = name === 'live' ? savedKey(name) : readEnv(KEYS)[TARGETS[name].savedAs];
  if (key) await checkReady(name, key);
  if (name === 'live') await confirmLive('builds the store app for');
  console.log(`\nChecking that Expo builds on ${name.toUpperCase()}...`);
  if (!expoIsRight(name, environments[0])) {
    fail("Nothing was built. To fix Expo's settings, run: npm run setup:keys");
  }
  process.exit(eas(buildArgs(profile, args)).status ?? 1);
}

/** Runs inside `eas env:exec`, which puts the Expo environment's values in process.env. */
function check(name) {
  const { variant, savedAs } = TARGETS[name];
  const problems = envProblems(backends[variant], process.env, readEnv(KEYS)[savedAs]);
  if (problems.length) fail(`Expo isn't set to ${name}:\n  ${problems.join('\n  ')}`, WRONG);
}

/** This database's key: saved before, already in .env.local, or pasted now. */
async function findKey(name, saved, local) {
  const { url } = backends[TARGETS[name].variant];
  let key =
    saved[TARGETS[name].savedAs] ?? (sameUrl(local[URL_NAME], url) ? local[KEY_NAME] : undefined);
  for (;;) {
    if (!key) {
      const ref = new URL(url).host.split('.')[0];
      console.log(`\nCopy the ${name} publishable key from this page:`);
      console.log(`  https://supabase.com/dashboard/project/${ref}/settings/api-keys`);
      key = await ask(`Paste the ${name} key: `);
    }
    const problem = keyProblem(key);
    const answer = problem ? null : await readExposedSchemas(url, key);
    const verdict = problem ? 'wrong' : keyVerdict(answer);
    if (verdict !== 'wrong') {
      if (verdict === 'ok') console.log(`The ${name} key works.`);
      else console.warn(`Saved the ${name} key without testing it: ${answer.error}`);
      return key;
    }
    console.log(problem ?? `The ${name} database refused that key.`);
    key = undefined;
  }
}

async function setup() {
  const saved = readEnv(KEYS);
  const local = readEnv(path.join(APP, '.env.local'));
  const keys = {};
  for (const [name, { savedAs }] of Object.entries(TARGETS)) {
    keys[savedAs] = await findKey(name, saved, local);
  }
  writeFileSync(KEYS, keysFile(keys), { mode: 0o600 });
  console.log('Saved both keys in apps/mobile/.env.keys, which git ignores.');

  console.log("\nChecking Expo's settings. This takes about a minute.");
  if (!eas(['whoami'], { quiet: true }).ok && !eas(['login']).ok) fail('Not signed in to Expo.');
  const pairs = Object.entries(TARGETS).flatMap(([name, t]) =>
    t.environments.map((environment) => [name, environment]),
  );
  if (!pairs.every(([name, environment]) => expoIsRight(name, environment))) {
    console.log("\nFixing Expo's settings...");
    // Control+C ends the eas command that is running; then fail() says what is left to do.
    process.on('SIGINT', () => {});
    const { remove, set } = expoChanges(backends, keys);
    for (const args of remove) {
      incomplete = true;
      const res = eas(args, { quiet: true });
      if (!res.ok && !alreadyGone(args, res.text)) fail(`A change on Expo failed:\n${res.text}`);
    }
    for (const args of set) {
      const res = eas(args, { quiet: true });
      if (!res.ok) fail(`A change on Expo failed:\n${res.text}`);
    }
    for (const [name, environment] of pairs) {
      if (!expoIsRight(name, environment)) fail(`The ${environment} settings are still wrong.`);
    }
    incomplete = false;
  }
  console.log('\nDone. On Expo, production uses live; preview and development use dev.');
  console.log('  npm run dev         run the app on dev');
  console.log('  npm run build:dev   build the dev app');
  console.log('  npm run build:testflight   build the dev app for iPhones, for TestFlight');
  console.log('  npm run live        run the app on live');
  console.log('  npm run build:live  build the store app');
}

const [command, ...rest] = process.argv.slice(2);
const [name, ...args] = rest;
if (command === 'setup') await setup();
else if (command === 'testflight') await build('dev', rest, TESTFLIGHT);
else if (!Object.hasOwn(TARGETS, name ?? ''))
  fail('Usage: app.mjs run|build|check dev|live, testflight, or setup');
else if (command === 'run') await run(name, args);
else if (command === 'build') await build(name, args);
else if (command === 'check') check(name);
else fail('Usage: app.mjs run|build|check dev|live, testflight, or setup');
