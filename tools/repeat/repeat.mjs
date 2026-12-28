// Runs a test suite again and again and says which tests fail only sometimes.
//   node tools/repeat/repeat.mjs jest <times> <out-dir>
//   node tools/repeat/repeat.mjs db <times> <out-dir>
// The nightly workflow `repeat` runs both (docs/testing.md, "Tests that fail at random").
// Writes one file per run and results.json to <out-dir>, and exits 1 when anything failed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { countFailures, jestFailures, tapFailures } from './results.js';

const [suite, timesText, out] = process.argv.slice(2);
const times = Number(timesText);
if (!['jest', 'db'].includes(suite) || !Number.isInteger(times) || times < 2 || !out) {
  console.error('Usage: node tools/repeat/repeat.mjs <jest|db> <times, 2 or more> <out-dir>');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

// One run takes 1 to 3 minutes.
const LIMIT = Number(process.env.REPEAT_LIMIT ?? 480); // seconds

/** Stops a run and everything it started. */
const stopAll = (child, signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Nothing of it is left, or it never started.
  }
};

let running;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (running) stopAll(running, 'SIGKILL');
    process.exit(1);
  });
}

/**
 * Runs a command that may hang. At the limit it stops it with everything it started,
 * which spawnSync's own timeout doesn't, and the status is null.
 */
function limited(command, args, stdout = 'pipe') {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: ['ignore', stdout, 'pipe'] });
    running = child;
    const text = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      child[name]?.setEncoding('utf8').on('data', (part) => (text[name] += part));
    }
    let late = false;
    const timers = [
      setTimeout(() => {
        late = true;
        stopAll(child, 'SIGTERM');
      }, LIMIT * 1000),
      setTimeout(() => stopAll(child, 'SIGKILL'), (LIMIT + 30) * 1000),
    ];
    let done = false;
    const end = (status) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      stopAll(child, 'SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      running = undefined;
      if (late) text.stderr += `\nStopped after ${LIMIT} seconds.`;
      resolve({ status: late ? null : status, ...text });
    };
    child.on('error', (error) => {
      text.stderr += `\n${error.message}`;
      end(null);
    });
    // Its output ends with it, unless something it started still holds the pipe.
    child.on('exit', (status) => {
      const grace = setTimeout(() => end(status), 5000);
      child.on('close', () => {
        clearTimeout(grace);
        end(status);
      });
    });
  });
}

// Stops by itself when this script is gone.
const LOOP = 'const p = process.ppid; while (process.ppid === p);';

/** Keeps every core busy until the returned function is called: a slow machine, without its memory use. */
function busy() {
  const loops = os.cpus().map(() => spawn(process.execPath, ['-e', LOOP], { stdio: 'ignore' }));
  return () => loops.forEach((loop) => loop.kill('SIGKILL'));
}

async function jestRun(n) {
  const file = path.resolve(out, `jest-${n}.json`);
  fs.rmSync(file, { force: true });
  // A busy machine finds the tests that depend on speed, so every other run has one.
  const quiet = n % 2 === 0 ? busy() : () => {};
  const { status, stderr } = await limited(
    'npx',
    ['jest', '--ci', '--silent', '--json', '--outputFile', file],
    'ignore',
  );
  quiet();
  let failures;
  try {
    failures = jestFailures(JSON.parse(fs.readFileSync(file, 'utf8')), process.cwd());
  } catch {
    // No report, or half of one.
    return { status: status || 1, failures: [], tail: stderr || 'Jest left no whole report.' };
  }
  return { status, failures, tail: stderr };
}

async function dbRun(n) {
  const { status, stdout, stderr } = await limited('bash', ['scripts/db/test-local.sh']);
  const text = `${stdout}\n${stderr}`;
  fs.writeFileSync(path.join(out, `db-${n}.log`), text);
  return { status, failures: tapFailures(text), tail: text };
}

/** The error is at the end of a long output. */
const lastLines = (text) =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .slice(-6)
    .join('\n');

const runs = [];
for (let n = 1; n <= times; n += 1) {
  const { status, failures, tail } = await (suite === 'jest' ? jestRun(n) : dbRun(n));
  // A run that failed and names no test broke before or beside the tests.
  if (status !== 0 && failures.length === 0) {
    failures.push({ test: 'the run itself, outside any test', message: lastLines(tail) });
  }
  runs.push(failures);
  // After every run, so that a job stopped halfway still says what it found.
  const results = { suite, times: n, failed: countFailures(runs) };
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`run ${n} of ${times}: ${failures.length ? `${failures.length} failed` : 'passed'}`);
  for (const { test } of failures) console.log(`  ${test}`);
}

process.exit(runs.some((failures) => failures.length) ? 1 : 0);
