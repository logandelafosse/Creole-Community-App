#!/usr/bin/env node
// Runs the local Supabase stack so the app can sign up against a real database.
// Needs Docker running. See docs/setup/local.md.
//
//   node tools/local/stack.mjs start [--host <ip>]  start, apply migrations and seed, write apps/mobile/.env.local
//   node tools/local/stack.mjs env [--host <ip>]    only rewrite apps/mobile/.env.local
//   node tools/local/stack.mjs reset                wipe the local database, re-apply migrations and seed
//   node tools/local/stack.mjs stop
//
// --host: 10.0.2.2 for the Android emulator, your computer's network IP for a phone.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLI_VERSION, appEnv, envFile, hostArg } from './stack-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV_FILE = path.join(root, 'apps/mobile/.env.local');

function supabase(args, capture = false) {
  const res = spawnSync('npx', ['--yes', `supabase@${CLI_VERSION}`, ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
  return res.stdout;
}

function writeEnv(host) {
  const env = appEnv(JSON.parse(supabase(['status', '-o', 'json'], true)), host);
  writeFileSync(ENV_FILE, envFile(env));
  console.log(`Wrote apps/mobile/.env.local (${env.EXPO_PUBLIC_SUPABASE_URL}).`);
  console.log('Sign-in codes: http://127.0.0.1:54324   Invite code: LOCAL-INVITE');
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'start') {
  supabase(['start']);
  writeEnv(hostArg(rest));
} else if (command === 'env') {
  writeEnv(hostArg(rest));
} else if (command === 'reset') {
  supabase(['db', 'reset']);
} else if (command === 'stop') {
  supabase(['stop']);
} else {
  console.error('Usage: node tools/local/stack.mjs start|env|reset|stop [--host <ip>]');
  process.exit(1);
}
