#!/usr/bin/env node
// Run on a PR's branch right before merging it. CI ran against main as it was
// then; another PR may have merged since. This fetches main and fails when a
// migration this branch adds is no longer numbered above main's (two PRs each
// added 0067 on Dec 22, 2026 and broke main's db job).
//   npm run pre-merge
import { execFileSync } from 'node:child_process';

execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { stdio: 'inherit' });
try {
  execFileSync('node', ['tools/db/check-migrations.mjs', 'origin/main'], { stdio: 'inherit' });
} catch {
  console.error(
    '\npre-merge: merge origin/main into this branch, renumber the new migration above ' +
      "main's, push, and wait for CI again before merging.",
  );
  process.exit(1);
}
console.log('pre-merge: safe to merge once CI is green on the current head.');
