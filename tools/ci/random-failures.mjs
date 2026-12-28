#!/usr/bin/env node
// Finds what fails at random, from the runs that happened anyway. It starts no test.
//
// The same code is often tested more than once: a pull request and then `main` after the
// merge, or a run that somebody started again. When a job fails once and passes once on the
// same code, the code isn't why. Each such failure goes to Sentry as one problem per test
// (or per step, when no test failed), and Sentry counts how often it comes back.
//
//   node tools/ci/random-failures.mjs                     what .github/workflows/random-failures.yml runs
//   node tools/ci/random-failures.mjs --since 2026-12-18  only shows what was found since then
//
// It reads GitHub through `gh`. SENTRY_DSN says where to send; without it, nothing is sent.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const DAY = 86_400_000;
/** How far back the other run of the same code may be. */
const LOOK_BACK = 14 * DAY;
/** The workflows whose result depends on the code alone. */
const WORKFLOWS = ['ci.yml', 'smoke.yml'];
/** `secrets` reads the whole history, so two runs of the same code can differ for a reason. */
const NEEDS_MORE_THAN_CODE = ['secrets'];
/**
 * The db job also compares a new migration with `main` as it is at that moment
 * (tools/db/check-migrations.mjs), so the same code can fail and pass there for a reason.
 */
const REASON = /but the base already has migrations up to|migrations that this branch hasn't seen/;
const SELF = 'random-failures.yml';
const FAILED = ['failure', 'timed_out'];
/** More tests than this failing at once have one cause, so they are one problem. */
const MANY = 5;

const plain = (log) =>
  log
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, '').trimEnd());

/**
 * What failed in a job, by name: Jest tests, pgTAP files, the first device flow, or else the
 * step that failed. Empty when the log gives a reason that isn't chance.
 * `job` is GitHub's job and `log` its log ('' when GitHub no longer has it).
 */
export function whatFailed(job, log) {
  // Without steps the job never started: no machine, or a limit on the account.
  if (REASON.test(log) || !job.steps?.length) return [];
  const names = new Set();
  let file = '';
  for (const line of plain(log)) {
    const failed = /^FAIL (?:\S+ )?(\S+\.test\.\w+)\b/.exec(line);
    if (failed) {
      file = failed[1];
      if (file.endsWith('.sql')) names.add(file);
    }
    // After one flow fails, the ones behind it often fail with it.
    const flow = /^\[Failed\] ([\w-]+) \(/.exec(line)?.[1];
    if (flow) return [`device flow: ${flow}`];
    const test = /^ {2}● (.+)$/.exec(line)?.[1];
    if (test === 'Test suite failed to run') names.add(`${file}: doesn't start`);
    else if (test && file && test !== 'Console') names.add(`${file}: ${test}`);
    const deno = /^(.+) => (?:\.\/)?(\S+_test\.ts):\d+:\d+$/.exec(line);
    if (deno) names.add(`${deno[2]}: ${deno[1]}`);
  }
  if (names.size > MANY) return [`over ${MANY} tests at once`];
  if (names.size) return [...names];
  const step = job.steps.find((one) => FAILED.includes(one.conclusion))?.name;
  // An action's version isn't part of its name.
  return [step ? `step: ${step.replace(/@[0-9a-f]{40}\b/, '')}` : 'the job itself'];
}

/**
 * The commit a job's log says it tested: actions/checkout asks git for it and prints it. For a
 * pull request that is its merge with `main`.
 */
export function testedCommit(log) {
  const lines = plain(log);
  const asked = lines.findIndex((line) => /\bgit log -1 --format=%H$/.test(line));
  return /^[0-9a-f]{40}$/.exec(lines[asked + 1] ?? '')?.[0];
}

/** Whether a green job really tested. A quiet night's `smoke` skips every step and is green. */
const tested = (job) =>
  job.conclusion === 'success' &&
  (job.workflow !== 'smoke.yml' ||
    job.steps?.some((s) => /^Run the .*\bflows?$/.test(s.name) && s.conclusion === 'success'));

/**
 * Jobs that failed and passed on what looks like the same code: [{ failed, passed }], where the
 * later of the two runs ended in the window. `runs` is [{ run, tree, workflow, jobs }], one for
 * each attempt; `run` is GitHub's number, the same when a run was started again.
 */
export function mixedJobs(runs, { since, until }) {
  const groups = new Map();
  for (const { run, tree, workflow, jobs } of runs) {
    // A run is on the list once all of it has ended.
    const ended = Math.max(...jobs.map((job) => Date.parse(job.completed_at) || 0));
    for (const job of jobs) {
      const group = [workflow, job.name, tree].join('\n');
      if (!groups.has(group)) groups.set(group, new Map());
      // Starting only the failed jobs again copies the others into the new attempt.
      const same = `${run} ${job.completed_at} ${job.conclusion}`;
      if (!groups.get(group).has(same)) {
        groups.get(group).set(same, { ...job, run, workflow, ended });
      }
    }
  }
  const mixed = [];
  for (const group of groups.values()) {
    const jobs = [...group.values()];
    for (const failed of jobs.filter((job) => FAILED.includes(job.conclusion))) {
      // The same run started again is surely the same code. Then the one that ended first.
      const [passed] = jobs
        .filter(tested)
        .filter((job) => job.run === failed.run || !NEEDS_MORE_THAN_CODE.includes(job.name))
        .sort((a, b) => (b.run === failed.run) - (a.run === failed.run) || a.ended - b.ended);
      if (!passed) continue;
      const known = Math.max(failed.ended, passed.ended);
      if (known > since && known <= until) mixed.push({ failed, passed });
    }
  }
  return mixed;
}

/** One failure, as Sentry's envelope takes it. The same failure always has the same event ID. */
export function sentryEnvelope({ failed, passed, name }) {
  const id = createHash('sha256')
    .update([failed.run, failed.name, failed.completed_at, name].join('\n'))
    .digest('hex')
    .slice(0, 32);
  const event = {
    event_id: id,
    timestamp: failed.completed_at,
    platform: 'other',
    level: 'warning',
    logger: 'random-failures',
    environment: 'ci',
    message: { formatted: `Fails at random: ${name}`.slice(0, 250) },
    fingerprint: ['fails-at-random', failed.workflow, failed.name, name],
    tags: { job: failed.name, workflow: failed.workflow },
    extra: { failed: failed.html_url, passed: passed.html_url },
  };
  return [{ event_id: id }, { type: 'event' }, event].map((x) => JSON.stringify(x)).join('\n');
}

/** Sends one envelope. The shape of the address: supabase/functions/_shared/sentry.ts. */
export async function send(dsn, body, post = fetch) {
  const m = /^https:\/\/([0-9a-f]+)@([a-z0-9.-]+)\/(\d+)$/i.exec(dsn.trim());
  if (!m) throw new Error('SENTRY_DSN is not a Sentry address.');
  const res = await post(`https://${m[2]}/api/${m[3]}/envelope/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-sentry-envelope',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_client=nouzot-ci/1.0, sentry_key=${m[1]}`,
    },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Sentry answered ${res.status}.`);
}

/** The run's summary. A name comes from a pull request, so it stays plain text. */
export function summary(found, since) {
  const from = new Date(since).toISOString().slice(0, 16).replace('T', ' ');
  if (!found.length) return `Nothing failed at random since ${from} UTC.\n`;
  const cell = (text) => `\`${text.replace(/[`|\r\n]/g, ' ')}\``;
  return [
    `Failed and passed on the same code, since ${from} UTC:`,
    '',
    '| What | Job | Failed | Passed |',
    '| --- | --- | --- | --- |',
    ...found.map(
      ({ name, failed, passed }) =>
        `| ${cell(name)} | ${cell(failed.name)} | [${failed.completed_at.slice(0, 10)}](${failed.html_url}) | [run](${passed.html_url}) |`,
    ),
    '',
  ].join('\n');
}

/** Runs `work` on each item, eight at a time. */
async function each(items, work) {
  const results = [];
  const next = items.entries();
  const worker = async () => {
    for (const [i, item] of next) results[i] = await work(item);
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return results;
}

/** `work`, or `otherwise` when GitHub no longer has it. Any other error stops the look. */
const unlessGone = (work, otherwise) =>
  work.catch((error) => {
    if (/HTTP (404|410|422)\b/.test(`${error.message} ${error.stderr ?? ''}`)) return otherwise;
    throw error;
  });

/**
 * Everything found in the window. `api` reads one GitHub path, `log` a job's log. GitHub allows
 * a workflow 1,000 reads an hour, so it reads jobs only where something can have gone wrong.
 */
export async function find({ api, log, since, until = Date.now() }) {
  const from = new Date(since - LOOK_BACK).toISOString().slice(0, 10);
  const listed = [];
  for (const workflow of WORKFLOWS) {
    for (let page = 1; ; page += 1) {
      const { workflow_runs: runs } = await api(
        `actions/workflows/${workflow}/runs?status=completed&created=%3E%3D${from}&per_page=100&page=${page}`,
      );
      for (const run of runs) listed.push({ ...run, workflow, tree: run.head_commit?.tree_id });
      // GitHub gives at most the newest 1,000.
      if (runs.length < 100 || page === 10) break;
    }
  }
  // One group for each version of the code. A run without a tree is a group of its own.
  const groups = new Map();
  for (const run of listed) {
    const key = `${run.workflow} ${run.tree ?? run.id}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const attempts = [...groups.values()]
    .filter(
      (group) =>
        (group.length > 1 || group[0].run_attempt > 1) &&
        group.some((run) => run.run_attempt > 1 || run.conclusion !== 'success') &&
        group.some((run) => Date.parse(run.updated_at) > since),
    )
    .flat()
    .flatMap((run) =>
      Array.from({ length: run.run_attempt }, (_, i) => ({ ...run, attempt: i + 1 })),
    );
  const runs = await each(attempts, async ({ id, attempt, tree, workflow }) => {
    const { jobs } = await api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
    return { run: id, tree: tree ?? id, workflow, jobs };
  });

  const treeOf = async (text) => {
    const commit = testedCommit(text);
    return commit && (await unlessGone(api(`git/commits/${commit}`), null))?.tree.sha;
  };
  const found = await each(mixedJobs(runs, { since, until }), async ({ failed, passed }) => {
    const text = await unlessGone(log(failed.id), '');
    if (failed.run !== passed.run) {
      // A pull request is tested together with `main` as it was then. Only the logs say which.
      const [one, other] = [await treeOf(text), await treeOf(await unlessGone(log(passed.id), ''))];
      if (!one || one !== other) return [];
    }
    return whatFailed(failed, text).map((name) => ({ failed, passed, name }));
  });
  return found
    .flat()
    .sort((a, b) => Date.parse(a.failed.completed_at) - Date.parse(b.failed.completed_at));
}

async function main() {
  const gh = promisify(execFile);
  const repo = process.env.GITHUB_REPOSITORY || 'logandelafosse/creole-community-app';
  const read = async (path) =>
    (await gh('gh', ['api', `repos/${repo}/${path}`], { maxBuffer: 1 << 28 })).stdout;
  const api = async (path) => JSON.parse(await read(path));

  const asked = process.argv.indexOf('--since');
  let since = Date.parse(process.argv[asked + 1]);
  let until = Date.now();
  if (asked === -1) {
    // From where the last good look ended, so nothing is missed or sent twice, and a night that
    // failed is made up for. Ten minutes back, because GitHub lists a run a little after its end.
    const start = (run) => Date.parse(run.created_at) - 600_000;
    until = start(await api(`actions/runs/${process.env.GITHUB_RUN_ID}`));
    const { workflow_runs: good } = await api(
      `actions/workflows/${SELF}/runs?status=success&branch=main&per_page=1`,
    );
    since = Math.max(good.length ? start(good[0]) : until - 2 * DAY, until - LOOK_BACK);
  }
  if (Number.isNaN(since)) throw new Error('--since needs a day, such as 2026-12-18.');

  const found = await find({ api, log: (id) => read(`actions/jobs/${id}/logs`), since, until });
  const text = summary(found, since);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (asked !== -1) return;
  const dsn = process.env.SENTRY_DSN;
  if (!dsn && found.length) {
    // Red, so that the next look starts from here again.
    throw new Error('SENTRY_DSN is not set, so nothing went to Sentry (docs/testing.md).');
  }
  for (const one of found) await send(dsn, sentryEnvelope(one));
  console.log(`Sent to Sentry: ${found.length}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
