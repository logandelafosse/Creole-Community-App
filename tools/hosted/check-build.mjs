#!/usr/bin/env node
// Runs on Expo's build machine before anything is installed (eas-build-pre-install
// in apps/mobile/package.json), so that a build started from Expo's site or by an
// agent gets the check that `npm run build:dev` and `build:live` make: Expo's
// settings must hold the right project's address and its publishable key.
import { readFileSync } from 'node:fs';
import { KEY_NAME, TARGETS, envProblems, keyProblem } from '../app/app-lib.mjs';

const app = new URL('../../apps/mobile/', import.meta.url);
const config = readFileSync(new URL('app.config.ts', app), 'utf8');
const ours = /EAS_PROJECT_ID = '([0-9a-f-]{36})'/.exec(config)?.[1];
if (!ours) throw new Error('apps/mobile/app.config.ts names no EAS_PROJECT_ID.');

if (process.env.EAS_BUILD_PROJECT_ID !== ours) {
  console.log('A copy of the app on another Expo project: its settings are its own.');
} else {
  const backends = JSON.parse(readFileSync(new URL('backends.json', app), 'utf8'));
  const name = process.env.APP_VARIANT === 'production' ? 'live' : 'dev';
  const problems = envProblems(backends[TARGETS[name].variant], process.env);
  const key = process.env[KEY_NAME];
  const wrongKey = key ? keyProblem(key) : null;
  if (wrongKey) problems.push(`${KEY_NAME}: ${wrongKey}`);
  if (problems.length) {
    console.error(`Expo's settings are not ${name}'s, so nothing is built:`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`Expo's settings are ${name}'s.`);
}
