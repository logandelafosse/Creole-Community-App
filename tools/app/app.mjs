#!/usr/bin/env node
// Runs or builds the app against the dev or the live database, with no env file
// to edit. See docs/deployment.md, "Switch between dev and live".
//
//   npm run dev [-- <expo start options>]        run it on dev, in Expo Go
//   npm run live [-- <expo start options>]       run it on live
//   npm run build:dev [-- android|ios|all ...]   build Nouzòt (Dev) on Expo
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
  KEY_NAME,
  TARGETS,
  URL_NAME,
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

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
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

const eas = (args, options) => npx(['--yes', 'eas-cli@latest', ...args], options);

async function ask(question) {
  if (!process.stdin.isTTY) fail('This needs an answer. Run it yourself in a terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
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

/** Live needs its tables and a typed yes, so nobody opens or builds it by accident. */
async function confirmLive(what) {
  const { schemas, error } = await readExposedSchemas(backends.production.url, savedKey('live'));
  if (schemas && !schemas.includes('api')) {
    fail(
      "The live database isn't set up yet, so the app can't work on it. " +
        'Apply the migrations first (docs/deployment.md, "Apply migrations").',
    );
  }
  if (error) console.warn(`Could not check whether live is ready: ${error}`);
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
  const env = appEnv(backends[variant], variant, savedKey(name));
  if (name === 'live') await confirmLive('opens the app on');
  console.log(`\nStarting the app on ${name.toUpperCase()} (${env[URL_NAME]}).\n`);
  // A setting in the shell wins over apps/mobile/.env.local, so that file can
  // keep pointing at the local stack.
  const start = startArgs(switched(name) ? ['--clear', ...args] : args);
  const res = npx(start, { env: { ...env, EXPO_PUBLIC_FAKE_ACCOUNT: '0' } });
  process.exit(res.status ?? 0);
}

/** Whether an Expo environment holds this database's values. */
function expoIsRight(name, environment, quiet) {
  const command = `node ../../tools/app/app.mjs check ${name}`;
  return eas(['env:exec', environment, command, '--non-interactive'], { quiet }).ok;
}

async function build(name, args) {
  const { profile, environments } = TARGETS[name];
  if (name === 'live') await confirmLive('builds the store app for');
  console.log(`\nChecking that Expo builds on ${name.toUpperCase()}...`);
  if (!expoIsRight(name, environments[0], false)) {
    fail("Nothing was built. If Expo's settings are wrong, this fixes them: npm run setup:keys");
  }
  process.exit(eas(buildArgs(profile, args)).status ?? 1);
}

/** Runs inside `eas env:exec`, which puts the Expo environment's values in process.env. */
function check(name) {
  const { variant, savedAs } = TARGETS[name];
  const problems = envProblems(backends[variant], process.env, readEnv(KEYS)[savedAs]);
  if (problems.length) fail(`Expo isn't set to ${name}:\n  ${problems.join('\n  ')}`);
  console.log(`Expo is set to ${name}.`);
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
  if (!pairs.every(([name, environment]) => expoIsRight(name, environment, true))) {
    const { remove, set } = expoChanges(backends, keys);
    for (const args of remove) {
      const res = eas(args, { quiet: true });
      if (!res.ok && !/not found/i.test(res.text)) fail(`Expo refused a change:\n${res.text}`);
    }
    for (const args of set) {
      const res = eas(args, { quiet: true });
      if (!res.ok) fail(`Expo refused a change. Run npm run setup:keys again:\n${res.text}`);
    }
    for (const [name, environment] of pairs) {
      if (!expoIsRight(name, environment, false)) {
        fail(`Expo's ${environment} environment is still wrong. Nothing should be built yet.`);
      }
    }
  }
  console.log('\nDone. On Expo, production uses live; preview and development use dev.');
  console.log('  npm run dev         run the app on dev');
  console.log('  npm run build:dev   build the dev app');
  console.log('  npm run live        run the app on live');
  console.log('  npm run build:live  build the store app');
}

const [command, ...rest] = process.argv.slice(2);
const [name, ...args] = rest;
if (command === 'setup') await setup();
else if (!Object.hasOwn(TARGETS, name ?? ''))
  fail('Usage: app.mjs run|build|check dev|live, or setup');
else if (command === 'run') await run(name, args);
else if (command === 'build') await build(name, args);
else if (command === 'check') check(name);
else fail('Usage: app.mjs run|build|check dev|live, or setup');
