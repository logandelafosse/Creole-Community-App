#!/usr/bin/env node
// Runs each pgTAP file with psql and checks its TAP output.
// Usage: node tools/db/run-tap.mjs <connection-url> <file>...
import { spawnSync } from 'node:child_process';
import { checkTap } from './tap.mjs';

const [url, ...files] = process.argv.slice(2);
let failed = 0;
for (const file of files) {
  const res = spawnSync(
    'psql',
    [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', file],
    { encoding: 'utf8' },
  );
  const output = `${res.stdout}\n${res.stderr}`;
  const result = checkTap(output);
  if (res.status !== 0 || !result.ok) {
    failed += 1;
    console.error(`FAIL ${file}`);
    console.error(output.trim());
    for (const p of result.problems) console.error(`  - ${p}`);
  } else {
    console.log(`ok   ${file} (${result.ran} tests)`);
  }
}
if (files.length === 0) console.log('No pgTAP files found.');
if (failed) {
  console.error(`${failed} of ${files.length} pgTAP files failed.`);
  process.exit(1);
}
