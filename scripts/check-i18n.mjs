#!/usr/bin/env node
// Checks the UI string catalogs (CI job `i18n`).
//
// - en.json is the source. fr.json, lou.json and es.json may hold any subset of its keys, never others.
// - A translated string has the same {{variables}} as the English one.
// - checked.json lists, per language, keys whose text a qualified speaker has checked;
//   each must exist in en.json and in that language's catalog.
// - No French or Kouri-Vini words in tests, seeds or fixtures (check-kv-text.mjs).
// - Every English key is used somewhere in app or module code (tests do not count).
//   A key is used when its full text appears as a string, or when code builds it
//   from a prefix, as in `errors.${code}`.
//
// Usage: node scripts/check-i18n.mjs [repo root]
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkKvText } from './check-kv-text.mjs';

export const LANGUAGES = ['fr', 'lou', 'es'];

/** A nested catalog as a list of [dotted key, value] pairs. */
export function flatten(catalog, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(catalog ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) out.push(...flatten(v, key));
    else out.push([key, v]);
  }
  return out;
}

/** The {{variable}} names in a string, sorted and without duplicates. */
export function variables(text) {
  const names = new Set();
  for (const m of String(text).matchAll(/\{\{\s*(?:- )?([A-Za-z_][\w]*)[^}]*\}\}/g)) {
    names.add(m[1]);
  }
  return [...names].sort();
}

/** Problems with the catalogs themselves. */
export function catalogProblems({ en, fr = {}, lou = {}, es = {}, checked = {} }) {
  const problems = [];
  const english = new Map(flatten(en));
  for (const [key, value] of english) {
    if (typeof value !== 'string' || value.trim() === '') {
      problems.push(`en: ${key} must be a non-empty string`);
    }
  }
  const others = {
    fr: new Map(flatten(fr)),
    lou: new Map(flatten(lou)),
    es: new Map(flatten(es)),
  };
  for (const lang of LANGUAGES) {
    for (const [key, value] of others[lang]) {
      if (!english.has(key)) {
        problems.push(`${lang}: ${key} is not in en.json`);
        continue;
      }
      if (typeof value !== 'string' || value.trim() === '') {
        problems.push(`${lang}: ${key} must be a non-empty string`);
        continue;
      }
      const want = variables(english.get(key)).join(', ');
      const got = variables(value).join(', ');
      if (want !== got) {
        problems.push(`${lang}: ${key} has variables [${got}] but English has [${want}]`);
      }
    }
  }
  for (const [lang, keys] of Object.entries(checked ?? {})) {
    if (!LANGUAGES.includes(lang)) {
      problems.push(`checked: unknown language "${lang}"`);
      continue;
    }
    if (!Array.isArray(keys)) {
      problems.push(`checked: ${lang} must be a list of keys`);
      continue;
    }
    for (const key of keys) {
      if (!english.has(key))
        problems.push(`checked: ${lang} lists ${key}, which is not in en.json`);
      else if (!others[lang].has(key)) {
        problems.push(`checked: ${lang} lists ${key}, which has no ${lang} text`);
      }
    }
  }
  return problems;
}

/** English keys that no source file uses. `sources` is a list of file texts. */
export function unusedKeys(en, sources) {
  const literals = new Set();
  const prefixes = new Set();
  for (const text of sources) {
    for (const m of text.matchAll(/(['"`])([A-Za-z][\w]*(?:\.[\w]+)+)\1/g)) literals.add(m[2]);
    for (const m of text.matchAll(/`([A-Za-z][\w]*(?:\.[\w]+)*\.)\$\{/g)) prefixes.add(m[1]);
  }
  return flatten(en)
    .map(([key]) => key)
    .filter((key) => !literals.has(key) && ![...prefixes].some((p) => key.startsWith(p)));
}

const SOURCE = /\.(ts|tsx|js|jsx|mjs)$/;
const SKIP_DIR = new Set(['node_modules', '__tests__', 'dist', 'build', '.expo']);

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SKIP_DIR.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE.test(entry.name) && !/\.test\.|_test\./.test(entry.name)) out.push(full);
  }
  return out;
}

/** App, module, and Edge Function sources, without tests. */
export function sourceFiles(root) {
  const files = walk(path.join(root, 'apps'), []);
  for (const pkg of readdirSync(path.join(root, 'packages'), { withFileTypes: true })) {
    if (pkg.isDirectory() && pkg.name !== 'catalogs') {
      walk(path.join(root, 'packages', pkg.name, 'src'), files);
    }
  }
  walk(path.join(root, 'supabase', 'functions'), files);
  return files;
}

export function check(root) {
  const read = (name) =>
    JSON.parse(readFileSync(path.join(root, 'packages', 'catalogs', name), 'utf8'));
  const catalogs = {
    en: read('en.json'),
    fr: read('fr.json'),
    lou: read('lou.json'),
    es: read('es.json'),
    checked: read('checked.json'),
  };
  const problems = catalogProblems(catalogs);
  const sources = sourceFiles(root).map((f) => readFileSync(f, 'utf8'));
  for (const key of unusedKeys(catalogs.en, sources)) problems.push(`en: ${key} is never used`);
  problems.push(...checkKvText(root));
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const problems = check(root);
  if (problems.length) {
    console.error(`i18n check: ${problems.length} problem(s)`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(
    'i18n check: catalogs are consistent, every English key is used, and tests hold no French or Kouri-Vini text.',
  );
}
