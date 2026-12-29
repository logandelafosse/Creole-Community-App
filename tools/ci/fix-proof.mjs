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

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-proof-'));

/** The branch in a folder of its own. `old`: with every file that isn't a test as it was before. */
function checkout(name, old) {
  const dir = path.join(temp, name);
  git('worktree', 'add', '--quiet', '--detach', dir, head);
  if (old) {
    const code = files.filter(([, file]) => !testKind(file));
    // First what is new, since a folder can stand where a file was.
    for (const [status, file] of code) {
      if (status === 'A') fs.rmSync(path.join(dir, file), { force: true });
    }
    const inside = (...args) => execFileSync('git', args, { cwd: dir });
    for (const [status, file] of code) {
      if (status === 'A') continue;
      const at = path.join(dir, file);
      if (fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) {
        fs.rmSync(at, { recursive: true });
      }
      inside('checkout', '--quiet', base, '--', `:(literal)${file}`);
    }
    // Some tests ask git which files there are.
    inside('add', '--all');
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

// Node hears of a signal only while it waits, so `run` waits a moment after each command. Listening
// keeps it alive to clean up.
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stopping = true));

async function run(command, args, cwd, env = {}) {
  const res = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    // The old code can hang where the new one doesn't.
    timeout: 5 * 60_000,
    env: { ...process.env, ...env },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const late = res.error?.code === 'ETIMEDOUT';
  if (stopping || (!late && ['SIGINT', 'SIGTERM'].includes(res.signal)))
    throw new Error('Stopped.');
  if (res.error && !late) {
    throw new Error(`${command} did not start (${res.error.code}). Is it installed?`);
  }
  return { ...res, late };
}

const tookTooLong = (file) => ({ file, state: 'hung', why: 'still running after 5 minutes' });

// Databases of this run alone: another branch may be checked on the same server at the same time.
const databases = [];
let server = process.env.DATABASE_URL;
async function database(dir) {
  const known = databases.find((d) => d.dir === dir);
  if (known) return known.url;
  if (!server) {
    // Started from the caller's folder: without Docker, up.sh keeps the server's files beside itself.
    const name = `kv_fix_${process.pid}_server`;
    const started = await run('bash', ['scripts/db/up.sh'], root, { KV_DB_NAME: name });
    server = /export DATABASE_URL='([^']+)'/.exec(started.stdout)?.[1];
    databases.push({ name });
  }
  const name = `kv_fix_${process.pid}_${path.basename(dir)}`;
  databases.push({ name });
  const up = await run('bash', ['scripts/db/up.sh'], dir, {
    KV_DB_NAME: name,
    ...(server ? { DATABASE_URL: server } : {}),
  });
  const url = /export KV_DEV_URL='([^']+)'/.exec(up.stdout)?.[1];
  // An up.sh from before KV_DB_NAME makes `kv_dev` whatever it is asked.
  if (up.status !== 0 || !url?.includes(name)) {
    throw new Error(`The database did not come up:\n${`${up.stdout}\n${up.stderr}`.slice(-2000)}`);
  }
  Object.assign(databases.at(-1), { dir, url });
  return url;
}

async function eachFile(list, results) {
  const all = [];
  for (const file of list) all.push(await results(file));
  return all.flat();
}

const RUNNERS = {
  async jest(dir, list) {
    const out = path.join(temp, 'jest.json');
    fs.rmSync(out, { force: true });
    const reporter = path.join(root, 'tools/ci/fix-proof-reporter.js');
    const res = await run(
      path.join(dir, 'node_modules/.bin/jest'),
      // In one process, which the time limit can stop, and without waiting for a forgotten timer.
      [
        '--ci',
        '--runInBand',
        '--forceExit',
        `--reporters=${reporter}`,
        '--runTestsByPath',
        ...list,
      ],
      dir,
      { FIX_PROOF_OUT: out },
    );
    if (res.late) return list.map(tookTooLong);
    if (/No tests found/.test(`${res.stdout}${res.stderr}`)) {
      return list.map((file) => ({ file, state: 'stopped', why: 'Jest is not set up to run it' }));
    }
    if (!fs.existsSync(out)) throw new Error(`Jest gave no result:\n${res.stderr.slice(-2000)}`);
    return readJest(JSON.parse(fs.readFileSync(out, 'utf8')), dir);
  },
  async database(dir, list) {
    const url = await database(dir);
    return eachFile(list, async (file) => {
      const args = [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', file];
      const res = await run('psql', args, dir);
      return res.late ? tookTooLong(file) : readTap(`${res.stdout}\n${res.stderr}`, file);
    });
  },
  async functions(dir, list) {
    const cwd = path.join(dir, 'supabase/functions');
    return eachFile(list, async (file) => {
      const args = ['test', '--no-check', '--allow-read=.', '--reporter=tap'];
      const res = await run('deno', [...args, path.relative('supabase/functions', file)], cwd);
      return res.late ? tookTooLong(file) : readTap(`${res.stdout}\n${res.stderr}`, file);
    });
  },
};

/** The results of these test files in one of the two folders. */
async function resultsOf(dir, list) {
  const all = [];
  for (const [kind, runner] of Object.entries(RUNNERS)) {
    const mine = list.filter((file) => testKind(file).run === kind);
    if (mine.length) all.push(...(await runner(dir, mine)));
  }
  return all;
}

let proof;
let problem;
try {
  const [old, now] = [checkout('old', true), checkout('now', false)];
  const list = tests.map(([, file]) => file);
  const results = { now: await resultsOf(now, list) };
  results.old = await resultsOf(old, list);
  proof = proofFrom(results);
  if (proof.ok) {
    // Once more on the new code: a test that now fails was upset by the run before it.
    results.now = await resultsOf(now, [...new Set(proof.shown.map((r) => r.file))]);
    proof = proofFrom(results);
  }
} catch (error) {
  problem = error;
} finally {
  for (const { name } of databases) {
    const sql = `drop database if exists ${name} with (force)`;
    if (server) spawnSync('psql', [server, '-X', '-q', '-c', sql]);
  }
  for (const name of ['old', 'now']) {
    spawnSync('git', ['worktree', 'remove', '--force', path.join(temp, name)]);
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
if (problem) {
  console.error(problem.message);
  end(2);
}
proof.lines.forEach((line) => say(line));
end(proof.ok ? 0 : 1);
