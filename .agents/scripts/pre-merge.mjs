#!/usr/bin/env node
// Run on a PR's branch right before merging it.
//   npm run pre-merge
//   npm run pre-merge -- --repairs-main     for the pull request that undoes or fixes what broke main
// 1. Merging stops while main's own checks are red (.agents/playbooks/undo-a-merge.md).
// 2. CI ran against main as it was then; another PR may have merged since. This fetches main and
//    fails when a migration this branch adds is no longer numbered above main's (two PRs each added
//    0067 on Dec 22, 2026 and broke main's db job), or when main has a migration that this branch's
//    own was never tried with.
import { execFileSync } from 'node:child_process';
import { mainChecks } from './lib/main-checks.mjs';

const RUNS = 'actions/workflows/ci.yml/runs?branch=main&event=push&per_page=30';

function stop(...lines) {
  console.error(['', ...lines].join('\n'));
  process.exit(1);
}

let runs;
try {
  const out = execFileSync('gh', ['api', `repos/{owner}/{repo}/${RUNS}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  runs = JSON.parse(out).workflow_runs;
} catch (error) {
  stop(
    `pre-merge: couldn't read main's checks from GitHub (${
      String(error.stderr || error.message)
        .trim()
        .split('\n')[0]
    }).`,
    "Don't merge without them. Try again, or look at the newest CI run on main yourself.",
  );
}
const { red, running, stopped, unknown } = mainChecks(runs);
const name = (run) => `${run.head_sha.slice(0, 7)} "${run.head_commit?.message.split('\n')[0]}"`;
if (red && !process.argv.includes('--repairs-main')) {
  stop(
    `pre-merge: main is red ${red.status === 'completed' ? 'since' : 'until its second run is done, for'} ${name(red)}: ${red.html_url}`,
    'Nothing merges until it is green again. Follow .agents/playbooks/undo-a-merge.md.',
    'Only the one pull request that repairs main merges now, as that page says.',
  );
}
if (red) console.log(`pre-merge: main is red since ${name(red)}. This merges as its repair.`);
if (unknown) stop('pre-merge: no finished CI run on main among the newest 30. Look at them first.');
for (const run of stopped) {
  console.log(
    `pre-merge: somebody stopped main's checks for ${name(run)}, so nobody knows about it.`,
  );
}
for (const run of running) console.log(`pre-merge: main's checks still run for ${name(run)}.`);

execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { stdio: 'inherit' });
try {
  execFileSync('node', ['tools/db/check-migrations.mjs', 'origin/main'], { stdio: 'inherit' });
} catch {
  stop(
    'pre-merge: merge origin/main into this branch, number the new migration above ' +
      "main's, run npm run types:gen, push, and wait for CI again before merging.",
  );
}
console.log('pre-merge: safe to merge once CI is green on the current head.');
