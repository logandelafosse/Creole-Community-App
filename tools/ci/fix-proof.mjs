#!/usr/bin/env node
// Does a fix's new test fail on the old code? A test that passes with and without the fix would not
// have caught the problem, and won't catch it when it comes back.
//
//   npm run fix-proof                       this branch against main
//   node tools/ci/fix-proof.mjs --base <commit> --head <commit>
//
// It checks out the branch twice in a temporary folder, once with every file that isn't a test put
// back as it was, runs the tests the branch changed in both, and lists the ones that fail before and
// pass after. In CI it runs for pull requests whose title starts with "fix" (docs/testing.md).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOW, proofFrom, readJest, readTap, testKind, withoutTest } from './fix-proof-lib.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const root = git('rev-parse', '--show-toplevel').trim();
process.chdir(root);

const event = process.env.GITHUB_EVENT_PATH
  ? JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request
  : undefined;
const head = git('rev-parse', arg('--head') ?? 'HEAD').trim();
const base = git('merge-base', arg('--base') ?? `origin/${event?.base.ref ?? 'main'}`, head).trim();
const summary = [];
const say = (text) => {
  // A name or a message can hold what GitHub's log takes for a command.
  const line = text.replace(/\s+/g, ' ').replaceAll('##[', '## [');
  console.log(line);
  summary.push(line);
};
function end(code) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  }
  process.exit(code);
}

const bodyFile = arg('--body-file');
const why = withoutTest(bodyFile ? fs.readFileSync(bodyFile, 'utf8') : event?.body);
if (why) {
  say(`No failing test, and the description says why: ${why}`);
  say('Whether that holds is for the reviewer.');
  end(0);
}

const changed = git('diff', '--no-renames', '--name-status', '-z', base, head).split('\0');
const files = [];
for (let i = 0; i + 1 < changed.length; i += 2) files.push([changed[i], changed[i + 1]]);
const tests = files.filter(([status, file]) => status !== 'D' && testKind(file)?.run);
if (!tests.length) {
  say('This fix changes no test.');
  say(HOW);
  end(1);
}

// A server that outlives the temporary folders: without Docker, up.sh keeps its files beside itself.
let server;
function databaseServer() {
  const up = run('bash', ['scripts/db/up.sh'], root, { KV_DB_NAME: 'kv_fix_server' });
  return /export DATABASE_URL='([^']+)'/.exec(up.stdout)?.[1];
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-proof-'));
/** The branch in a folder of its own. `old`: with every file that isn't a test as it was before. */
function checkout(name, old) {
  const dir = path.join(temp, name);
  git('worktree', 'add', '--quiet', '--detach', dir, head);
  if (old) {
    for (const [status, file] of files) {
      if (testKind(file)) continue;
      if (status === 'A') fs.rmSync(path.join(dir, file), { force: true });
      else {
        execFileSync('git', ['checkout', '--quiet', base, '--', `:(literal)${file}`], { cwd: dir });
      }
    }
  }
  // The installed packages, but the workspace's own from this folder.
  const from = path.join(root, 'node_modules');
  const to = path.join(dir, 'node_modules');
  if (fs.existsSync(from)) {
    const real = fs.realpathSync(from);
    fs.mkdirSync(path.join(to, '@kv'), { recursive: true });
    for (const entry of fs.readdirSync(real)) {
      if (entry !== '@kv') fs.symlinkSync(path.join(real, entry), path.join(to, entry));
    }
    for (const entry of fs.readdirSync(path.join(real, '@kv'))) {
      fs.symlinkSync(fs.readlinkSync(path.join(real, '@kv', entry)), path.join(to, '@kv', entry));
    }
  }
  return dir;
}

const run = (command, args, cwd, env = {}) =>
  spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    // The old code can hang where the new one doesn't.
    timeout: 5 * 60_000,
    env: { ...process.env, ...env },
  });

const tookTooLong = (file) => ({ file, state: 'stopped', why: 'still running after 5 minutes' });

const RUNNERS = {
  jest(dir, list) {
    const out = path.join(temp, `jest-${path.basename(dir)}.json`);
    const reporter = path.join(root, 'tools/ci/fix-proof-reporter.js');
    const res = run(
      path.join(dir, 'node_modules/.bin/jest'),
      ['--ci', `--reporters=${reporter}`, '--runTestsByPath', ...list],
      dir,
      { FIX_PROOF_OUT: out },
    );
    if (res.error?.code === 'ETIMEDOUT') return list.map(tookTooLong);
    if (!fs.existsSync(out)) throw new Error(`Jest gave no result:\n${res.stderr?.slice(-2000)}`);
    return readJest(JSON.parse(fs.readFileSync(out, 'utf8')), dir);
  },
  database(dir, list) {
    const database = `kv_fix_${path.basename(dir)}`;
    server ??= process.env.DATABASE_URL ?? databaseServer();
    const up = run('bash', ['scripts/db/up.sh'], dir, {
      KV_DB_NAME: database,
      ...(server ? { DATABASE_URL: server } : {}),
    });
    const url = /export KV_DEV_URL='([^']+)'/.exec(up.stdout)?.[1];
    if (up.status !== 0 || !url) {
      throw new Error(
        `The database did not come up:\n${`${up.stdout}\n${up.stderr}`.slice(-2000)}`,
      );
    }
    return list.flatMap((file) => {
      const args = [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', file];
      const res = run('psql', args, dir);
      if (res.error?.code === 'ETIMEDOUT') return tookTooLong(file);
      if (res.error) throw res.error;
      return readTap(`${res.stdout}\n${res.stderr}`, file);
    });
  },
  functions(dir, list) {
    const cwd = path.join(dir, 'supabase/functions');
    return list.flatMap((file) => {
      const args = ['test', '--no-check', '--allow-read=.', '--reporter=tap'];
      const res = run('deno', [...args, path.relative('supabase/functions', file)], cwd);
      if (res.error?.code === 'ETIMEDOUT') return tookTooLong(file);
      if (res.error) throw new Error(`Deno did not start (${res.error.code}). Install it first.`);
      return readTap(`${res.stdout}\n${res.stderr}`, file);
    });
  },
};

let proof;
try {
  const dirs = { old: checkout('old', true), now: checkout('now', false) };
  const results = { old: [], now: [] };
  for (const kind of Object.keys(RUNNERS)) {
    const list = tests.map(([, file]) => file).filter((file) => testKind(file).run === kind);
    if (!list.length) continue;
    for (const side of ['now', 'old']) results[side].push(...RUNNERS[kind](dirs[side], list));
  }
  proof = proofFrom(results);
} finally {
  for (const name of ['old', 'now']) {
    spawnSync('git', ['worktree', 'remove', '--force', path.join(temp, name)]);
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
proof.lines.forEach((line) => say(line));
end(proof.ok ? 0 : 1);
