#!/usr/bin/env node
// PR gates: line limits, template headings, UI evidence and design line for
// agent PRs. In CI it reads the pull_request event. Locally:
//   node .agents/scripts/pr-gates.mjs [--base <ref>] [--body-file pr.md]
// Locally the base defaults to the branch this one is stacked on (the closest
// unmerged remote branch in its history), else origin/main.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runGates } from './lib/pr-rules.mjs';
import { stackBase } from './lib/stack.mjs';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

let body = '';
let branch = '';
let author = '';
let base = arg('--base');
let checkBody = true;

if (process.env.GITHUB_EVENT_PATH && process.env.GITHUB_EVENT_NAME === 'pull_request') {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  body = event.pull_request.body ?? '';
  branch = event.pull_request.head.ref;
  author = event.pull_request.user?.login ?? '';
  base = event.pull_request.base.sha;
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

const files = git('diff', '--numstat', `${base}...HEAD`)
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [added, deleted, path] = line.split('\t');
    // Binary files show "-"; they do not count as lines.
    return { path, added: Number(added) || 0, deleted: Number(deleted) || 0 };
  });

const results = runGates({ body, files, branch, author, checkBody });
let failed = false;
for (const [name, r] of results) {
  const mark = r.level === 'error' ? 'FAIL' : r.level === 'warn' ? 'WARN' : 'ok';
  console.log(`${mark.padEnd(4)} ${name}: ${r.message}`);
  if (r.level === 'error') failed = true;
}
if (!checkBody) console.log('note Template and UI evidence skipped (pass --body-file to check).');
process.exit(failed ? 1 : 0);
