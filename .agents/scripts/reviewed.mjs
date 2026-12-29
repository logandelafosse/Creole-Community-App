#!/usr/bin/env node
// A reviewer's pass counts only for the code that was read. This names a change by its content, so
// one more push takes the pass away, and merging main in doesn't (`changeHash` in lib/stack.mjs).
//   npm run reviewed                          prints the line for the description (the reviewer runs it)
//   npm run reviewed -- --body-file pr.md     checks a description, as the check `reviewed` does
// In CI this is main's copy, which reads the pull request as data.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { REVIEWED, changeId, reviewProblem } from './lib/owner-review.mjs';
import { isDependabot } from './lib/pr-rules.mjs';
import { changeHash, stackBase } from './lib/stack.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function answer(body, hash) {
  const problem = reviewProblem(body, hash);
  if (problem) console.error(`FAIL ${problem}`);
  else console.log('ok   A reviewer passed exactly this change.');
  process.exit(problem ? 1 : 0);
}

if (process.env.GITHUB_EVENT_PATH && process.env.GITHUB_EVENT_NAME === 'pull_request_target') {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (isDependabot(pr.user?.login)) {
    console.log('ok   A package update from Dependabot. The owner merges these himself.');
    process.exit(0);
  }
  answer(pr.body ?? '', changeHash(pr.base.sha, pr.head.sha));
}

const option = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
if (git('status', '--porcelain', '--untracked-files=no')) {
  console.error('Commit first. A review is of commits, and this folder has other changes.');
  process.exit(1);
}
const base = option('--base') ?? stackBase({ current: git('rev-parse', '--abbrev-ref', 'HEAD') });
const hash = changeHash(base, 'HEAD');
const file = option('--body-file');
if (file) answer(readFileSync(file, 'utf8'), hash);
console.log(`Compared with ${base}:\n**${REVIEWED}:** ${changeId(hash)}`);
