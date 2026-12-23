#!/usr/bin/env node
// Creates the labels send-feedback puts on issues in the private feedback repo
// (FB14; PRD 3.7, owner setup step 3).
//
//   node scripts/feedback/labels.mjs --repo <owner/name> [--dry-run]
//
// Runs `gh label create <name> --repo <owner/name> --color ... --description
// ... --force` for each label in LABELS (tools/feedback/feedback-lib.mjs), so a
// second run updates them instead of failing. Needs the GitHub CLI signed in
// as an account that can write to that repo. The repo has no default and is
// never written into this repo; the script refuses the public code repo, any
// repo a remote of this checkout points at (any host), and runs nothing when
// it can't read the remotes.
// --dry-run prints the commands and runs none.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  codeRepoRefusal,
  labelCommands,
  parseLabelsArgs,
} from '../../tools/feedback/feedback-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const quote = (arg) => (/^[\w:./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

function main() {
  const opts = parseLabelsArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(opts.error);
    process.exit(1);
  }
  const remotes = spawnSync('git', ['remote', '-v'], { cwd: root, encoding: 'utf8' });
  const refusal = codeRepoRefusal(opts.repo, remotes.status === 0 ? remotes.stdout : '');
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const commands = labelCommands(opts.repo);
  if (opts.dryRun) {
    console.log(`Dry run: ${commands.length} labels; nothing is sent.`);
    for (const args of commands) console.log(['gh', ...args].map(quote).join(' '));
    return;
  }
  let failed = 0;
  for (const args of commands) {
    const res = spawnSync('gh', args, { stdio: ['ignore', 'inherit', 'inherit'] });
    if (res.error || res.status !== 0) {
      failed += 1;
      console.error(`Could not create ${args[2]}${res.error ? `: ${res.error.message}` : ''}`);
    }
  }
  console.log(`${commands.length - failed} of ${commands.length} labels created or updated.`);
  if (failed) process.exit(1);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === self) main();
