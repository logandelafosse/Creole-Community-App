#!/usr/bin/env node
// Fails when a PR changes, renames or deletes a migration that already
// exists on the base branch. New migrations are fine. A rename the owner
// approved is listed in tools/db/migration-renames.json (from, to, reason).
// It also fails when two migrations share a number, or when a migration this
// branch adds is not numbered above every migration on the base: two PRs that
// each added 0067 once merged minutes apart and broke main. And when it adds one
// while the base has some that it hasn't seen. Run it against a
// fresh main just before merging (`npm run pre-merge`).
// Usage: node tools/db/check-migrations.mjs [base-ref]
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MIGRATIONS = 'supabase/migrations/';
const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

/** status lines from `git diff --name-status`: "M\tpath", "R100\told\tnew" */
// `renames`: [{ from, to }] file names the owner approved renaming.
export function migrationProblems(nameStatus, renames = []) {
  const problems = [];
  for (const line of nameStatus.split('\n').filter(Boolean)) {
    const [status, ...paths] = line.split('\t');
    const touched = paths.filter((p) => p.startsWith(MIGRATIONS));
    if (touched.length === 0) continue;
    const approved = (renames ?? []).some(
      (r) => MIGRATIONS + r.from === paths[0] && MIGRATIONS + r.to === paths[1],
    );
    if (status.startsWith('R') && paths.length === 2 && approved) continue;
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

const number = (name) => (/^(\d{4})_/.exec(name) ?? [])[1];

/** Problems with migration numbers: `base` and `here` are file names. */
// `renames`: approved ones, as above. A renamed file is not one the branch hasn't seen.
export function numberProblems(base, here, renames = []) {
  const problems = [];
  const seen = new Map();
  for (const name of here.filter(number)) {
    const n = number(name);
    if (seen.has(n)) problems.push(`${seen.get(n)} and ${name} share the number ${n}.`);
    else seen.set(n, name);
  }
  const top = base.map(number).filter(Boolean).sort().at(-1) ?? '0000';
  const onBase = new Set(base);
  const added = here.filter((f) => number(f) && !onBase.has(f));
  // A migration written before the base's newest one can bring back an older version of the same
  // function, with a check gone from it that docs/security/access-rules.md still lists.
  const unseen = base.filter(
    (f) =>
      number(f) && !here.includes(f) && !renames.some((r) => r.from === f && here.includes(r.to)),
  );
  if (added.length && unseen.length) {
    problems.push(
      `The base has migrations that this branch hasn't seen (${unseen.join(', ')}). ` +
        'Merge the base in, and run npm run types:gen again.',
    );
  }
  for (const name of added) {
    if (number(name) <= top) {
      problems.push(
        `${name} is new here, but the base already has migrations up to ${top}. ` +
          'Merge the base in and renumber it above them.',
      );
    }
  }
  return problems;
}

function main() {
  const base = process.argv[2] || 'origin/main';
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  // Compare the fork point with the working tree, so uncommitted edits count too.
  const forkPoint = git('merge-base', base, 'HEAD');
  const out = git('diff', '--name-status', forkPoint, '--', MIGRATIONS);
  const { renames } = JSON.parse(readFileSync('tools/db/migration-renames.json', 'utf8'));
  const baseNames = git('ls-tree', '--name-only', base, MIGRATIONS)
    .split('\n')
    .filter(Boolean)
    .map((p) => p.slice(MIGRATIONS.length));
  const hereNames = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql'));
  const problems = [
    ...migrationProblems(out, renames),
    ...numberProblems(baseNames, hereNames, renames),
  ];
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(
    `Migrations: no existing file changed; numbers are unique and new ones follow ${base}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
