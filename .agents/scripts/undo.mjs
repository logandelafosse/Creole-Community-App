#!/usr/bin/env node
// Takes one merge back: makes a branch from the newest main with the opposite change, ready for a
// pull request. It pushes and merges nothing (.agents/playbooks/undo-a-merge.md).
//   npm run undo -- 372          the pull request's number
//   npm run undo -- 3f2a1bc      or its commit on main
// The database only moves forward: a migration that merged may already be applied, so it stays, with
// everything that describes the database. A new migration undoes it.
import { execFileSync } from 'node:child_process';
import { git, isClean } from './lib/stack.mjs';

const DATABASE = [
  /^supabase\/(migrations|tests)\//,
  /^supabase\/invariant_exemptions\.sql$/,
  /(^|\/)database\.types\.ts$/,
  /^docs\/security\/access-rules\.md$/,
];
const isDatabase = (path) => DATABASE.some((re) => re.test(path));
const list = (...args) =>
  git('-c', 'core.quotePath=false', ...args)
    .split('\n')
    .filter(Boolean);

function stop(...lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

const [wanted, ...more] = process.argv.slice(2);
if (!wanted || more.length) stop('Usage: npm run undo -- <pull request number or commit>');
if (!isClean()) stop('This folder has changes. Commit them first; undo never stashes.');

execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { stdio: 'inherit' });
const merges = list('log', 'origin/main', '--first-parent', '--format=%H %s').map((line) => ({
  commit: line.slice(0, 40),
  subject: line.slice(41),
}));
const number = /^#?(\d{1,5})$/.exec(wanted)?.[1];
const found = merges.filter(({ commit, subject }) =>
  number ? subject.endsWith(`(#${number})`) : wanted.length >= 7 && commit.startsWith(wanted),
);
if (found.length !== 1) {
  stop(
    found.length
      ? `${wanted} fits ${found.length} merges on main. Name the commit instead:`
      : `Nothing on main is ${number ? `pull request #${number}` : wanted}.`,
    ...found.map(({ commit, subject }) => `  ${commit.slice(0, 7)} ${subject}`),
  );
}
const [{ commit, subject }] = found;
if (list('rev-list', '--parents', '-n1', commit)[0].split(' ').length !== 2) {
  stop(`${commit.slice(0, 7)} has more than one parent. Undo it by hand.`);
}

const short = number ?? /\(#(\d+)\)$/.exec(subject)?.[1] ?? commit.slice(0, 7);
const branch = `claude/undo-${short}`;
if (list('for-each-ref', '--format=%(refname)', `refs/heads/${branch}`).length) {
  stop(`There is a branch ${branch} already. Go on with it, or delete it first.`);
}
const before = git('rev-parse', '--abbrev-ref', 'HEAD');
const back = before === 'HEAD' ? git('rev-parse', 'HEAD') : before;
const changed = list('diff', '--name-only', '--no-renames', `${commit}~1`, commit);
const migrations = changed.filter((path) => path.startsWith('supabase/migrations/'));

git('checkout', '--quiet', '--no-track', '-b', branch, 'origin/main');
try {
  execFileSync('git', ['revert', '--no-commit', commit], { stdio: 'ignore' });
} catch {
  // A conflict. What stands in it is read below.
}
if (migrations.length) {
  const kept = changed.filter(isDatabase);
  const there = new Set(list('ls-tree', '-r', '--name-only', 'origin/main', '--', ...kept));
  if (there.size) git('checkout', '--quiet', 'origin/main', '--', ...there);
  const gone = kept.filter((path) => !there.has(path));
  if (gone.length) git('rm', '--quiet', '--force', '--ignore-unmatch', '--', ...gone);
}
const conflicts = list('diff', '--name-only', '--diff-filter=U');
if (conflicts.length) {
  git('reset', '--quiet', '--hard');
  git('checkout', '--quiet', back);
  git('branch', '--quiet', '-D', branch);
  const since = list('log', '--format=  %h %s', `${commit}..origin/main`, '--', ...conflicts);
  stop(
    `Can't take back "${subject}" by itself: later merges changed the same lines.`,
    ...conflicts.map((path) => `  ${path}`),
    'These changed those files since. Undo the newest first, or repair main with a new change:',
    ...since,
  );
}

if (list('diff', '--cached', '--name-only').length) {
  git('commit', '--quiet', '-m', `revert: ${subject}`, '-m', `This reverts commit ${commit}.`);
  console.log(`Branch ${branch} takes back "${subject}".`);
} else console.log(`Branch ${branch} is empty: "${subject}" only changed the database.`);

const left = [];
if (migrations.length) {
  left.push(
    `The database: ${migrations.join(', ')} stays, with its tests and generated files. Add a new migration that undoes it, and change the tests to match.`,
  );
}
if (changed.some((path) => path.startsWith('supabase/functions/'))) {
  left.push(
    'The server functions: after the merge, run the `functions` job where they were deployed.',
  );
}
if (changed.some((path) => /^(apps|packages)\//.test(path))) {
  left.push('The app: a phone keeps the old code until it has a new build.');
}
if (left.length) console.log(['', 'Not undone by this:', ...left.map((l) => `- ${l}`)].join('\n'));
console.log(
  `\nNext: npm run pr-ready, the reviewer's pass, and a pull request titled "revert: ${subject}".`,
);
