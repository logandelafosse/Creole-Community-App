#!/usr/bin/env node
// One local command that mirrors CI. Run before `gh pr create`.
//   npm run pr-ready [-- --body-file pr.md]
import { spawnSync } from 'node:child_process';

const steps = [
  ['lint', ['npm', 'run', 'lint']],
  ['format', ['npm', 'run', 'format:check']],
  ['typecheck', ['npm', 'run', 'typecheck']],
  ['i18n', ['npm', 'run', 'i18n:check']],
  ['test', ['npm', 'test', '--', '--ci']],
  ['pr-gates', ['node', '.agents/scripts/pr-gates.mjs', ...process.argv.slice(2)]],
];

for (const [name, [cmd, ...args]] of steps) {
  console.log(`\n== ${name} ==`);
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\npr-ready failed at ${name}.`);
    process.exit(r.status ?? 1);
  }
}
console.log('\npr-ready: all checks passed.');
