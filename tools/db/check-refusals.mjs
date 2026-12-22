#!/usr/bin/env node
// Every refusal an api function can raise ('kv:<code>') has a pgTAP test.
// REVIEW.md asks for one test per refused path; reviewers kept finding codes
// with none. This is a static check: for each api function (its newest
// definition in supabase/migrations/, plus the module function of the same name
// it calls), every code it raises must appear in a test file that also names
// the function. It can't prove the test hits that function, but it catches a
// refusal no test mentions at all.
//
// Gaps that existed on Dec 22, 2026 are listed in refusal-baseline.json; the
// check fails on new gaps and on baseline rows that are now covered (delete
// them). Usage: node tools/db/check-refusals.mjs [--write-baseline]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATIONS = 'supabase/migrations';
const TESTS = 'supabase/tests';
const BASELINE = 'tools/db/refusal-baseline.json';
// Raised by every member RPC before any rule; one test per module covers it.
const SKIP = new Set(['unauthenticated']);

const FN = /create\s+(?:or\s+replace\s+)?function\s+([a-z_]+)\.("?[a-z_]+"?)\s*\(/gi;

/** { 'schema.name': body } from migration texts in order; the newest wins. */
export function functionBodies(sqlTexts) {
  const out = {};
  for (const sql of sqlTexts) {
    const starts = [...sql.matchAll(FN)];
    starts.forEach((m, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].index : sql.length;
      const text = sql.slice(m.index, end);
      const tag = /as\s+(\$[a-z_]*\$)/i.exec(text);
      const body = tag
        ? text.slice(tag.index, text.indexOf(tag[1], tag.index + tag[0].length))
        : text;
      out[`${m[1].toLowerCase()}.${m[2].replace(/"/g, '').toLowerCase()}`] = body;
    });
  }
  return out;
}

export function codesIn(body) {
  return [...new Set([...body.matchAll(/'kv:([a-z_]+)'/g)].map((m) => m[1]))]
    .filter((c) => !SKIP.has(c))
    .sort();
}

/** [{ fn, code }] for api functions whose codes no test file names with them. */
export function refusalGaps(bodies, testTexts) {
  const gaps = [];
  for (const [fn, body] of Object.entries(bodies)) {
    if (!fn.startsWith('api.')) continue;
    const name = fn.slice(4);
    let codes = codesIn(body);
    for (const [other, otherBody] of Object.entries(bodies)) {
      if (other !== fn && other.endsWith(`.${name}`) && body.includes(`${other}(`)) {
        codes = [...new Set([...codes, ...codesIn(otherBody)])];
      }
    }
    if (codes.length === 0) continue;
    const word = new RegExp(`(^|[^a-z_])${name}([^a-z_]|$)`);
    const mentioned = testTexts.filter((t) => word.test(t)).join('\n');
    for (const code of codes.sort()) {
      if (!mentioned.includes(`kv:${code}`)) gaps.push({ fn, code });
    }
  }
  return gaps.sort((a, b) => `${a.fn} ${a.code}`.localeCompare(`${b.fn} ${b.code}`));
}

export function compare(gaps, baseline) {
  const key = (g) => `${g.fn} ${g.code}`;
  const known = new Set(baseline.map(key));
  const now = new Set(gaps.map(key));
  return {
    added: gaps.filter((g) => !known.has(key(g))),
    covered: baseline.filter((g) => !now.has(key(g))),
  };
}

function readDir(dir, suffix) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(suffix))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'));
}

function main() {
  const gaps = refusalGaps(functionBodies(readDir(MIGRATIONS, '.sql')), readDir(TESTS, '.sql'));
  if (process.argv.includes('--write-baseline')) {
    writeFileSync(BASELINE, JSON.stringify(gaps, null, 2) + '\n');
    console.log(`Wrote ${gaps.length} rows to ${BASELINE}.`);
    return;
  }
  const { added, covered } = compare(gaps, JSON.parse(readFileSync(BASELINE, 'utf8')));
  for (const g of added) {
    console.error(
      `${g.fn} can raise kv:${g.code}, and no pgTAP file that names it tests that code. ` +
        'Add a test for the refusal.',
    );
  }
  for (const g of covered) {
    console.error(`${g.fn} kv:${g.code} is now tested: delete its row from ${BASELINE}.`);
  }
  if (added.length || covered.length) process.exit(1);
  console.log(`Refusal coverage: no new gaps (${gaps.length} known in ${BASELINE}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
