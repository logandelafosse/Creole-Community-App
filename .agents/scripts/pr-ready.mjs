#!/usr/bin/env node
// One local command for the CI checks that need only npm packages. Run before `gh pr create`.
//   npm run pr-ready [-- --body-file pr.md]
//   npm run pr-ready -- --changed   # while iterating: lint, format and Jest on
//                                   # the files changed since the base only
// Run the full command once before opening the PR.
import { execFileSync, spawnSync } from 'node:child_process';
import { checksNotRun } from './lib/pr-rules.mjs';
import { stackBase } from './lib/stack.mjs';

const args = process.argv.slice(2);
const changed = args.includes('--changed');
const passThrough = args.filter((a) => a !== '--changed');

function changedFiles(filter = 'ACMR') {
  const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const base = stackBase({ current });
  const out = execFileSync('git', ['diff', '--name-only', `--diff-filter=${filter}`, base], {
    encoding: 'utf8',
  });
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    encoding: 'utf8',
  });
  return {
    base,
    files: [...new Set([...out.split('\n'), ...untracked.split('\n')])].filter(Boolean),
  };
}

let steps;
if (changed) {
  const { base, files } = changedFiles();
  const code = files.filter((f) => /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f));
  console.log(`pr-ready --changed: ${files.length} file(s) changed since ${base}.`);
  steps = [
    [
      'lint (changed files)',
      code.length ? ['npx', 'eslint', '--max-warnings=0', '--no-warn-ignored', ...code] : null,
    ],
    [
      'format (changed files)',
      files.length ? ['npx', 'prettier', '--check', '--ignore-unknown', ...files] : null,
    ],
    ['typecheck', ['npm', 'run', 'typecheck']],
    ['i18n', ['npm', 'run', 'i18n:check']],
    ['db checks', ['npm', 'run', 'lint:db']],
    ['api types', ['npm', 'run', 'types:gen', '--', '--check']],
    ['map', ['npm', 'run', 'map', '--', '--check']],
    ['test (changed since base)', ['npx', 'jest', '--ci', `--changedSince=${base}`]],
  ];
} else {
  steps = [
    ['lint', ['npm', 'run', 'lint']],
    ['format', ['npm', 'run', 'format:check']],
    ['typecheck', ['npm', 'run', 'typecheck']],
    ['i18n', ['npm', 'run', 'i18n:check']],
    ['api types', ['npm', 'run', 'types:gen', '--', '--check']],
    ['test', ['npm', 'test', '--', '--ci']],
    ['pr-gates', ['node', '.agents/scripts/pr-gates.mjs', ...passThrough]],
  ];
}

for (const [name, command] of steps) {
  if (!command) continue;
  const [cmd, ...cmdArgs] = command;
  console.log(`\n== ${name} ==`);
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\npr-ready failed at ${name}.`);
    process.exit(r.status ?? 1);
  }
}
if (changed) {
  console.log('\npr-ready --changed: passed. Run npm run pr-ready (full) before opening the PR.');
} else {
  console.log('\npr-ready: all checks passed. CI also runs these, which it did not:');
  for (const check of checksNotRun(changedFiles('ACDMR').files)) console.log(`  ${check}`);
}
