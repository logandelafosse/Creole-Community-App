#!/usr/bin/env node
// Decides whether a pull request waits for the owner's press of Approve
// (.github/workflows/owner-review.yml, docs/agents/owner-review.md). Runs on GitHub from main's
// copy and reads the pull request as data. Writes `ask` and `change` for the next job, and fails
// while the pull request isn't ready to be shown.
import { appendFileSync, readFileSync } from 'node:fs';
import { environmentProblems } from '../../tools/hosted/hosted-lib.mjs';
import {
  approvedBefore,
  describeKinds,
  ownerKinds,
  ownerTemplateProblems,
  reviewProblem,
  workflowProblem,
} from './lib/owner-review.mjs';
import { isDependabot } from './lib/pr-rules.mjs';
import { changeHash, changedLines, rawContentAt } from './lib/stack.mjs';

const repository = process.env.GITHUB_REPOSITORY;
const owner = process.env.GITHUB_REPOSITORY_OWNER;
const ENVIRONMENT = 'owner-review';

async function github(route) {
  const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const res = await fetch(`${base}/repos/${repository}/${route}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GH_TOKEN}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${route}.`);
  return res.json();
}

function finish(outputs, ...lines) {
  const text = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, text.join(''));
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n\n')}\n`);
  }
}

function stop(...lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

/** Earlier runs for this pull request that the owner answered, newest first. */
async function answeredRuns(pr) {
  const answered = [];
  const query = `event=pull_request_target&created=>=${pr.created_at.slice(0, 10)}&per_page=100`;
  for (let page = 1; page <= 10; page++) {
    const list = await github(`actions/workflows/owner-review.yml/runs?${query}&page=${page}`);
    const runs = list?.workflow_runs ?? [];
    for (const run of runs) {
      if (!run.display_title?.startsWith(`#${pr.number} `)) continue;
      const approvals = (await github(`actions/runs/${run.id}/approvals`)) ?? [];
      if (!approvals.length) continue;
      const jobs = await github(`actions/runs/${run.id}/jobs?filter=all&per_page=100`);
      answered.push({ title: run.display_title, approvals, jobs: jobs?.jobs ?? [] });
    }
    if (runs.length < 100) break;
  }
  return answered;
}

// A run started again by hand brings the old description along, so this reads the one of now.
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
const pr = await github(`pulls/${event.number}`);
if (pr?.head?.sha !== event.head.sha) {
  stop('This run is for older code. The newest run answers for the pull request.');
}
const files = changedLines(pr.base.sha, pr.head.sha);
for (const { path } of files.filter((f) => /^\.github\/workflows\/.*\.ya?ml$/i.test(f.path))) {
  // A file that is gone makes no check. A name that isn't plain text can't be looked up.
  const problem = path.includes('\uFFFD')
    ? 'has an odd name'
    : workflowProblem(path, rawContentAt(pr.head.sha, path) ?? '');
  if (problem) stop(`${path} ${problem}. Two checks could end up with one name.`);
}

const kinds = ownerKinds({ files, body: pr.body ?? '', branch: pr.head.ref });
const change = changeHash(pr.base.sha, pr.head.sha);

if (!kinds.length) {
  finish(
    { ask: false, change },
    "This change is on none of the owner's lists. It passes by itself.",
  );
  process.exit(0);
}
const why = `This change waits for the owner: ${describeKinds(kinds)}.`;

if (
  approvedBefore({
    runs: await answeredRuns(pr),
    number: pr.number,
    change,
    owner,
  })
) {
  finish({ ask: false, change }, why, 'He approved this same change before, so it passes.');
  process.exit(0);
}

// Dependabot writes its own description.
const problems = isDependabot(pr.user?.login)
  ? []
  : [...ownerTemplateProblems(pr.body ?? ''), reviewProblem(pr.body ?? '', change)].filter(Boolean);
if (problems.length) {
  stop(
    why,
    "He isn't asked yet, because the description isn't ready " +
      '(.github/PULL_REQUEST_TEMPLATE/owner-review.md):',
    ...problems.map((p) => `  ${p}`),
  );
}

// GitHub makes a missing environment by itself, without any rule, and the change would pass.
const environment = await github(`environments/${ENVIRONMENT}`);
if (!environment)
  stop(why, `GitHub has no environment "${ENVIRONMENT}" yet, so nobody can approve.`);
const rules = environment.deployment_branch_policy?.custom_branch_policies
  ? await github(`environments/${ENVIRONMENT}/deployment-branch-policies?per_page=100`)
  : null;
const unsafe = environmentProblems(ENVIRONMENT, environment, rules?.branch_policies, owner);
if (unsafe.length) {
  stop(
    why,
    `The environment "${ENVIRONMENT}" isn't set up safely:`,
    ...unsafe.map((p) => `  ${p}`),
  );
}

finish({ ask: true, change }, why, 'Press Approve once you have read the description.');
