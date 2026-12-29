#!/usr/bin/env node
// PR gates: line limits, template headings, a proof for each criterion, whether the change waits
// for the owner, UI evidence and design line for agent PRs. In CI this is main's copy, which reads the pull request
// as data: its description from the event, its files from git. Locally:
//   node .agents/scripts/pr-gates.mjs [--base <ref>] [--body-file pr.md]
// Locally the base defaults to the branch this one is stacked on (the closest
// unmerged remote branch in its history), else origin/main.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runGates } from './lib/pr-rules.mjs';
import { changedLines, filesAt, stackBase } from './lib/stack.mjs';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

let body = '';
let branch = '';
let author = '';
let base = arg('--base');
let head = 'HEAD';
let checkBody = true;

if (process.env.GITHUB_EVENT_PATH && process.env.GITHUB_EVENT_NAME === 'pull_request_target') {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  body = event.pull_request.body ?? '';
  branch = event.pull_request.head.ref;
  author = event.pull_request.user?.login ?? '';
  base = event.pull_request.base.sha;
  head = event.pull_request.head.sha;
} else {
  branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (!base) {
    base = stackBase({ current: branch });
    console.log(`base ${base}${base === 'origin/main' ? '' : ' (stacked; pass --base to change)'}`);
  }
  const bodyFile = arg('--body-file');
  if (bodyFile) body = readFileSync(bodyFile, 'utf8');
  else checkBody = false;
}

const files = changedLines(base, head);
const results = runGates({ body, files, tree: filesAt(head), branch, author, checkBody });
let failed = false;
for (const [name, r] of results) {
  const mark = r.level === 'error' ? 'FAIL' : r.level === 'warn' ? 'WARN' : 'ok';
  // The message can repeat the description, and GitHub's log obeys what looks like a command.
  const message = r.message.replace(/\s+/g, ' ').replaceAll('##[', '## [');
  console.log(`${mark.padEnd(4)} ${name}: ${message}`);
  if (r.level === 'error') failed = true;
}
if (!checkBody) console.log('note Template and UI evidence skipped (pass --body-file to check).');
process.exit(failed ? 1 : 0);
