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
  if (REASON.test(log)) return [];
  const names = new Set();
  let file = '';
  for (const line of plain(log)) {
    const failed = /^FAIL (?:\S+ )?(\S+\.(?:test\.\w+|test\.sql))\b/.exec(line);
    if (failed) {
      file = failed[1];
      if (file.endsWith('.sql')) names.add(file);
    }
    // After one flow fails, the ones behind it often fail with it.
    const flow = /^\[Failed\] ([\w-]+) \(/.exec(line)?.[1];
    if (flow) return [`device flow: ${flow}`];
    const test = /^\s+● (.+)$/.exec(line)?.[1];
    if (test === 'Test suite failed to run') names.add(`${file}: doesn't start`);
    else if (test?.includes(' › ')) names.add(`${file}: ${test}`);
  }
  if (names.size > MANY) return [`${names.size > 20 ? 'over 20' : 'over 5'} tests at once`];
  if (names.size) return [...names];
  const step = job.steps?.find((one) => FAILED.includes(one.conclusion))?.name;
  return [step ? `step: ${step}` : 'the job itself'];
}

/** The commit a job's log says it tested. For a pull request that is its merge with `main`. */
export const testedCommit = (log) =>
  /\+([0-9a-f]{40}):refs\/remotes\/(?:pull\/\d+\/merge|origin\/)/.exec(log)?.[1];

/**
 * Jobs that failed and passed on what looks like the same code: [{ failed, passed }], where the
 * later of the two ended after `since`. `runs` is [{ tree, workflow, jobs }]. A job has `run`,
 * GitHub's number of its run, which is the same when a run was started again.
 */
export function mixedJobs(runs, since) {
  const groups = new Map();
  for (const { tree, workflow, jobs } of runs) {
    for (const job of jobs) {
      const key = [workflow, job.name, tree].join('\n');
      groups.set(key, [...(groups.get(key) ?? []), { ...job, workflow }]);
    }
  }
  const mixed = [];
  for (const jobs of groups.values()) {
    const passes = jobs.filter((job) => job.conclusion === 'success');
    for (const failed of jobs.filter((job) => FAILED.includes(job.conclusion))) {
      // The same run started again is surely the same code. Then the one that ended first.
      const [passed] = passes
        .filter((job) => job.run === failed.run || !NEEDS_MORE_THAN_CODE.includes(job.name))
        .sort(
          (a, b) =>
            (b.run === failed.run) - (a.run === failed.run) ||
            Date.parse(a.completed_at) - Date.parse(b.completed_at),
        );
      if (!passed) continue;
      const known = Math.max(Date.parse(failed.completed_at), Date.parse(passed.completed_at));
      if (known > since) mixed.push({ failed, passed });
    }
  }
  return mixed;
}

/** One failure, as Sentry's envelope takes it. The same failure always has the same event ID. */
export function sentryEnvelope({ failed, passed, name }) {
  const id = createHash('sha256').update(`${failed.id}\n${name}`).digest('hex').slice(0, 32);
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
  const cell = (text) => text.replace(/[`|<>\[\]\r\n]/g, ' ');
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

/** Everything that failed at random since then. `api` reads one GitHub path, `log` a job's log. */
export async function find({ api, log, since, now = Date.now() }) {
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
  const times = new Map();
  for (const { workflow, tree } of listed) {
    times.set(workflow + tree, (times.get(workflow + tree) ?? 0) + 1);
  }
  const again = listed.filter(
    (r) => r.run_attempt > 1 || (r.tree && times.get(r.workflow + r.tree) > 1),
  );
  const attempts = again.flatMap((run) =>
    Array.from({ length: run.run_attempt }, (_, i) => ({ ...run, attempt: i + 1 })),
  );
  const runs = await each(attempts, async ({ id, attempt, tree, workflow }) => {
    const { jobs } = await api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
    return { tree: tree ?? id, workflow, jobs: jobs.map((job) => ({ ...job, run: id })) };
  });

  const treeOf = async (text) => {
    const commit = testedCommit(text);
    return commit && (await api(`git/commits/${commit}`).catch(() => null))?.tree.sha;
  };
  const found = await each(mixedJobs(runs, since), async ({ failed, passed }) => {
    const text = await log(failed.id).catch(() => '');
    if (failed.run !== passed.run) {
      // A pull request is tested together with `main` as it was then. Only the logs say which.
      const [one, other] = [await treeOf(text), await treeOf(await log(passed.id).catch(() => ''))];
      if (!one || one !== other) return [];
    }
    return whatFailed(failed, text).map((name) => ({ failed, passed, name }));
  });
  return found
    .flat()
    .filter(({ failed }) => Date.parse(failed.completed_at) <= now)
    .sort((a, b) => Date.parse(a.failed.completed_at) - Date.parse(b.failed.completed_at));
}

async function main() {
  const gh = promisify(execFile);
  const repo = process.env.GITHUB_REPOSITORY || 'logandelafosse/creole-community-app';
  const read = async (path) =>
    (await gh('gh', ['api', `repos/${repo}/${path}`], { maxBuffer: 1 << 28 })).stdout;
  const api = async (path) => JSON.parse(await read(path));

  const asked = process.argv.indexOf('--since');
  let since = asked === -1 ? NaN : Date.parse(process.argv[asked + 1]);
  if (asked === -1) {
    // From where the last good run began, so a night that failed is made up for.
    const { workflow_runs: runs } = await api(
      `actions/workflows/${SELF}/runs?status=success&branch=main&per_page=1`,
    );
    since = Math.max(Date.parse(runs[0]?.created_at ?? 0), Date.now() - LOOK_BACK);
    if (!runs.length) since = Date.now() - 2 * DAY;
  }
  if (Number.isNaN(since)) throw new Error('--since needs a day, such as 2026-12-18.');

  const found = await find({ api, log: (id) => read(`actions/jobs/${id}/logs`), since });
  const text = summary(found, since);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (asked !== -1) return;
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) {
    console.log('::warning::SENTRY_DSN is not set, so nothing went to Sentry (docs/testing.md).');
    return;
  }
  for (const one of found) await send(dsn, sentryEnvelope(one));
  console.log(`Sent to Sentry: ${found.length}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
