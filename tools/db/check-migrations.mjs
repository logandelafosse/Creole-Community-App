#!/usr/bin/env node
// Fails when a PR changes, renames or deletes a migration that already
// exists on the base branch. New migrations are fine.
// Usage: node tools/db/check-migrations.mjs [base-ref]
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MIGRATIONS = 'supabase/migrations/';
const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

/** status lines from `git diff --name-status`: "M\tpath", "R100\told\tnew" */
export function migrationProblems(nameStatus) {
  const problems = [];
  for (const line of nameStatus.split('\n').filter(Boolean)) {
    const [status, ...paths] = line.split('\t');
    const touched = paths.filter((p) => p.startsWith(MIGRATIONS));
    if (touched.length === 0) continue;
    if (status === 'A') {
      const name = touched[0].slice(MIGRATIONS.length);
      if (!NAME.test(name)) problems.push(`${touched[0]}: name must look like 0001_kernel.sql`);
      continue;
    }
    problems.push(
      `${touched.join(' -> ')}: existing migrations can't be changed (${status}). Add a new one.`,
    );
  }
  return problems;
}

function main() {
  const base = process.argv[2] || 'origin/main';
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  // Compare the fork point with the working tree, so uncommitted edits count too.
  const forkPoint = git('merge-base', base, 'HEAD');
  const out = git('diff', '--name-status', forkPoint, '--', MIGRATIONS);
  const problems = migrationProblems(out);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('Migrations: no existing file changed.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
