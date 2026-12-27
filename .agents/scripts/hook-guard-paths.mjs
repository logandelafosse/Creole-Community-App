#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook: checks protected files. It refuses an agent's change to one,
 * whether the call is an edit tool's or a shell command that plainly writes the file. It also
 * refuses the owner's own presses on GitHub (lib/owner-calls.mjs).
 * Reads the hook payload from stdin. Exit 2 blocks the tool call and shows stderr to the agent.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ownerCall } from './lib/owner-calls.mjs';
import { OWNER_FILES } from './lib/protected.mjs';
import { shellWrites } from './lib/shell-writes.mjs';

const MIGRATIONS = 'supabase/migrations/';

/**
 * Whether main already has the migration: a branch may still edit, rename or renumber one it adds.
 * In a checkout that doesn't know origin/main, whether the file is there. A pattern (*.sql) stands
 * for each file it matches.
 */
function onBase(rel, abs, root) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  const known = git('rev-parse', '--verify', '--quiet', 'origin/main^{commit}').status === 0;
  if (!/[*?[]/.test(rel)) {
    return known ? git('cat-file', '-e', `origin/main:${rel}`).status === 0 : fs.existsSync(abs);
  }
  const folder = path.join(root, MIGRATIONS);
  const files = known
    ? git('ls-tree', '--name-only', 'origin/main', MIGRATIONS).stdout.split('\n')
    : fs.existsSync(folder)
      ? fs.readdirSync(folder).map((name) => MIGRATIONS + name)
      : [];
  const pattern = rel.replace(/\[[^\]]*\]|[.*+?^${}()|[\]\\]/g, (m) =>
    m === '*' ? '.*' : m === '?' || m.length > 1 ? '.' : `\\${m}`,
  );
  return files.some((file) => new RegExp(`^${pattern}$`).test(file));
}

export const PROTECTED = [
  ...OWNER_FILES,
  {
    test: (rel) => path.basename(rel) === 'database.types.ts',
    why: 'Generated file. Regenerate it with the project script.',
  },
  {
    test: (rel, abs, root) => rel.startsWith(MIGRATIONS) && onBase(rel, abs, root),
    why: 'Existing migrations are immutable. Add a new migration file instead.',
  },
];

const SELF = '.agents/scripts/hook-guard-paths.mjs';

/** The checkout of this repo a file is in, a second worktree included; null outside one. */
function checkoutOf(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, SELF))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

/** Why the call is refused, or null. `cwd` is the folder the agent is in, anywhere in the repo. */
export function check(payload, cwd = process.cwd()) {
  const input = payload.tool_input || {};
  const file = input.file_path || input.notebook_path;
  if (typeof input.command === 'string' && ownerCall(input.command)) {
    return (
      'Refused: only the owner approves a run or changes an environment or a secret on GitHub ' +
      '(docs/agents/hosted-jobs.md).'
    );
  }
  const files = file
    ? [path.resolve(cwd, file)]
    : typeof input.command === 'string'
      ? shellWrites(input.command, cwd, checkoutOf(path.join(cwd, '_')) ?? cwd)
      : [];
  for (const abs of files) {
    const root = checkoutOf(abs);
    if (!root) continue;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const hit = PROTECTED.find((p) => p.test(rel, abs, root));
    if (hit) return `Refused: ${rel} is protected. ${hit.why}`;
  }
  return null;
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch {
    process.exit(0);
  }
  const payload = raw ? JSON.parse(raw) : {};
  const reason = check(payload, payload.cwd || process.cwd());
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) main();
