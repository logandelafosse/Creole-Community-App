#!/usr/bin/env node
// Runs each pgTAP file with psql and checks its TAP output.
// Usage: node tools/db/run-tap.mjs <connection-url> <file>...
// A `# SKIP` test fails the run unless allowed below or KV_ALLOW_TAP_SKIP=1.
import { spawnSync } from 'node:child_process';
import { checkTap } from './tap.mjs';

// Skips that are correct on the CI image (supabase/postgres), where a test
// covers a path the image cannot reach. Anything else fails the run. file is
// the path suffix; reason is the exact text the test gives skip().
const ALLOWED_SKIPS = [
  // The image's auth schema is real and 103 tests the no-Vault fallback only on stand-in databases.
  {
    file: '103_apple_tokens.test.sql',
    reason: 'Vault exists here; the fallback is simulated on the stand-in database',
  },
  // The CI image has no auth.sessions table, so the session check cannot run there.
  { file: '095_account_deletion.test.sql', reason: 'this database has no auth.sessions table' },
];
const isAllowed = (file, reason) =>
  ALLOWED_SKIPS.some((a) => file.endsWith(a.file) && a.reason === reason);

const [url, ...files] = process.argv.slice(2);
const allowAll = process.env.KV_ALLOW_TAP_SKIP === '1';
let failed = 0;
const unexpected = [];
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
    const n = result.skips.length;
    console.log(`ok   ${file} (${result.ran} tests${n ? `, ${n} skipped` : ''})`);
    for (const reason of new Set(result.skips)) {
      console.log(`       skipped: ${reason}`);
      if (!isAllowed(file, reason)) unexpected.push({ file, reason });
    }
  }
}
if (files.length === 0) console.log('No pgTAP files found.');
if (unexpected.length && !allowAll) {
  console.error('\nThese pgTAP tests skipped, so they did not check anything:');
  for (const { file, reason } of unexpected) console.error(`  ${file}: ${reason}`);
  console.error('Fix the database so they run, or set KV_ALLOW_TAP_SKIP=1 to allow skips.');
  failed += 1;
}
if (failed) {
  console.error(`${failed} problem(s) in ${files.length} pgTAP files.`);
  process.exit(1);
}
