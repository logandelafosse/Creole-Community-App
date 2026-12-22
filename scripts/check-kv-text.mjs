// Invariant 5 outside the catalogs: no Kouri-Vini or French text in tests,
// seeds, fixtures or smoke flows. Reviewers found it twice (a Kouri-Vini
// greeting in a pgTAP test, a French group name in another) because
// check-i18n.mjs only reads the catalogs.
//
// A word is flagged when it has a French or Kouri-Vini accent (é, è, ò, ç ...)
// or is a common greeting that is never English. People's names, brand names
// and content names supplied by Nouzòt or Jou Jòrdi go in kv-text-allow.json
// with a reason. Words that were already there on Dec 22, 2026 are listed per
// file in kv-text-baseline.json; delete a row when its word is gone.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const ALLOW_FILE = 'scripts/kv-text-allow.json';
export const BASELINE_FILE = 'scripts/kv-text-baseline.json';

// Tests, seeds, fixtures and smoke flows: where invented text tends to land.
const SCANNED = [
  /(^|\/)__tests__\//,
  /\.test\.(ts|tsx|js|jsx|mjs|sql)$/,
  /(^|\/)fixtures\//,
  /^supabase\/seed\.sql$/,
  /^supabase\/migrations\/.*seed.*\.sql$/,
  /^tools\/smoke\/|^\.maestro\//,
];
const TEXT = /\.(ts|tsx|js|jsx|mjs|sql|json|ya?ml|md)$/;

const ACCENT = /[àâçéèêëîïôûùüÿœòìÀÂÇÉÈÊËÎÏÔÛÙÜŸŒÒÌ]/;
// Unaccented French or Kouri-Vini words with no English use.
export const MARKERS = new Set([
  'bonjour',
  'bonjou',
  'bonsoir',
  'bonswa',
  'merci',
  'mesi',
  'bienvenue',
  'byenvini',
  'aujourd',
  'demain',
  'dimanche',
  'lundi',
  'mardi',
  'mercredi',
  'jeudi',
  'vendredi',
  'samedi',
  'avec',
  'pour',
  'dans',
  'nous',
  'vous',
  'sont',
  'mais',
  'aussi',
  'toujours',
]);

export function isScanned(file) {
  return TEXT.test(file) && SCANNED.some((re) => re.test(file));
}

/** The flagged words in a text, lower-cased, sorted, without duplicates. */
export function flaggedWords(text) {
  const found = new Set();
  for (const m of text.matchAll(/[\p{L}]+/gu)) {
    const word = m[0];
    const lower = word.toLowerCase();
    if (ACCENT.test(word) || MARKERS.has(lower)) found.add(lower);
  }
  return [...found].sort();
}

/** Problems for { file: text }, given allowed words and the per-file baseline. */
export function kvTextProblems(files, allow, baseline) {
  const allowed = new Set(Object.keys(allow).map((w) => w.toLowerCase()));
  const problems = [];
  const seen = {};
  for (const [file, text] of Object.entries(files)) {
    const words = flaggedWords(text).filter((w) => !allowed.has(w));
    seen[file] = new Set(words);
    const known = new Set(baseline[file] ?? []);
    for (const w of words) {
      if (!known.has(w)) {
        problems.push(
          `${file}: "${w}" looks like French or Kouri-Vini. Use English test text ` +
            `(invariant 5), or add a name to ${ALLOW_FILE} with the reason.`,
        );
      }
    }
  }
  for (const [file, words] of Object.entries(baseline)) {
    for (const w of words) {
      if (!seen[file]?.has(w))
        problems.push(`${BASELINE_FILE}: "${w}" is gone from ${file}; delete it.`);
    }
  }
  return problems;
}

export function scannedFiles(root) {
  const out = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
  const files = {};
  for (const file of out.split('\n').filter(isScanned)) {
    try {
      files[file] = readFileSync(path.join(root, file), 'utf8');
    } catch {
      // Deleted in the working tree.
    }
  }
  return files;
}

export function checkKvText(root) {
  const read = (name) => JSON.parse(readFileSync(path.join(root, name), 'utf8'));
  const allow = read(ALLOW_FILE);
  delete allow.$comment;
  return kvTextProblems(scannedFiles(root), allow, read(BASELINE_FILE));
}

/** The baseline for the files as they are now (for a one-time refresh). */
export function currentBaseline(root) {
  const allow = JSON.parse(readFileSync(path.join(root, ALLOW_FILE), 'utf8'));
  const allowed = new Set(Object.keys(allow).map((w) => w.toLowerCase()));
  const out = {};
  for (const [file, text] of Object.entries(scannedFiles(root))) {
    const words = flaggedWords(text).filter((w) => !allowed.has(w));
    if (words.length) out[file] = words;
  }
  return out;
}
