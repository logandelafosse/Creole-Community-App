#!/usr/bin/env node
// Every paged api list (returns rows and takes a cursor or page size) has a
// query-plan test: it is called as api.<name>( in a supabase/tests/*query_plan*.test.sql
// file, which seeds volume and fails on a sequential scan. Slow feeds were
// found only by reviewers running EXPLAIN by hand (2.4 s and 13-18 s pages).
//
// Lists that existed without one on Dec 22, 2026 are in
// plan-coverage-baseline.json; a new list fails until it has a plan test.
//   node tools/db/check-plan-coverage.mjs [--write-baseline]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATIONS = 'supabase/migrations';
const TESTS = 'supabase/tests';
const BASELINE = 'tools/db/plan-coverage-baseline.json';
const FN = /create\s+(?:or\s+replace\s+)?function\s+api\.("?[a-z_]+"?)\s*\(/gi;

/** Names of api functions whose newest definition is a paged list. */
export function pagedLists(sqlTexts) {
  const paged = new Map();
  for (const sql of sqlTexts) {
    for (const m of sql.matchAll(FN)) {
      const header = sql.slice(m.index, sql.indexOf('$', m.index));
      const name = m[1].replace(/"/g, '').toLowerCase();
      paged.set(
        name,
        /returns\s+(table|setof)/i.test(header) && /\b(cursor|cursor_at|page_size)\b/i.test(header),
      );
    }
  }
  return [...paged]
    .filter(([, isPaged]) => isPaged)
    .map(([name]) => name)
    .sort();
}

export function uncovered(lists, planTestTexts) {
  const text = planTestTexts.join('\n');
  return lists.filter((name) => !new RegExp(`api\\.${name}\\s*\\(`).test(text));
}

function main() {
  const sql = readdirSync(MIGRATIONS)
    .sort()
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'));
  const plans = readdirSync(TESTS)
    .filter((f) => /query_plan/.test(f))
    .map((f) => readFileSync(join(TESTS, f), 'utf8'));
  const missing = uncovered(pagedLists(sql), plans);
  if (process.argv.includes('--write-baseline')) {
    writeFileSync(BASELINE, JSON.stringify(missing, null, 2) + '\n');
    console.log(`Wrote ${missing.length} names to ${BASELINE}.`);
    return;
  }
  const baseline = new Set(JSON.parse(readFileSync(BASELINE, 'utf8')));
  const problems = [
    ...missing
      .filter((n) => !baseline.has(n))
      .map(
        (n) =>
          `api.${n} is a paged list with no query-plan test. Add it to a ` +
          'supabase/tests/*query_plan*.test.sql file (see 102_query_plans).',
      ),
    ...[...baseline]
      .filter((n) => !missing.includes(n))
      .map((n) => `api.${n} now has a plan test (or is gone): delete it from ${BASELINE}.`),
  ];
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`Plan coverage: no new paged list without a plan test (${baseline.size} known).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
