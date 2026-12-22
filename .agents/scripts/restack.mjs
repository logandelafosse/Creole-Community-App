#!/usr/bin/env node
// Move this branch onto main after the branch it was stacked on merged
// (squash merges leave the parent's commits behind). Refuses a dirty tree
// instead of stashing: a failed stash once lost uncommitted work.
//   npm run restack -- <parent-branch>
import { execFileSync } from 'node:child_process';
import { git, isClean } from './lib/stack.mjs';

const parent = process.argv[2];
if (!parent) {
  console.error('Usage: npm run restack -- <parent-branch>');
  process.exit(2);
}
if (!isClean()) {
  console.error('The working tree has changes. Commit them first; restack never stashes.');
  process.exit(1);
}
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch === 'HEAD') {
  console.error('Check out your branch first; restack works on a named branch.');
  process.exit(1);
}
execFileSync('git', ['fetch', 'origin', 'main', parent], { stdio: 'inherit' });
const fork = git('merge-base', 'HEAD', `origin/${parent}`);
console.log(`Replaying ${branch}'s commits after ${fork.slice(0, 7)} onto origin/main ...`);
execFileSync('git', ['rebase', '--onto', 'origin/main', fork, branch], { stdio: 'inherit' });
console.log(`Done. Push with: git push --force-with-lease origin ${branch}`);
