// Pure helpers for scripts/db/import-library.mjs (tested in tools/__tests__).
import { ENVS } from './migrate-lib.mjs';

export const DEFAULT_FILE = 'data/library/nouzot.json';
export const USAGE =
  'Usage: import-library.mjs --env dev|prod|local [--file <export.json>] [--confirm <prod-ref>]';

/** { env, file, confirm? } or { error }. */
export function parseImportArgs(argv) {
  const opts = { file: DEFAULT_FILE };
  for (let i = 0; i < argv.length; i += 2) {
    const name = { '--env': 'env', '--file': 'file', '--confirm': 'confirm' }[argv[i]];
    if (!name || argv[i + 1] === undefined) return { error: USAGE };
    opts[name] = argv[i + 1];
  }
  return ENVS.includes(opts.env) ? opts : { error: USAGE };
}

const TYPES = ['book', 'learning', 'podcast', 'video', 'music'];
const LANGUAGES = ['kouri_vini', 'louisiana_french', 'louisiana_spanish'];

/**
 * What is wrong with an export, one line each. The database checks every row
 * too; this catches what it can't: two rows for one link, and an email address,
 * which this public repo must not hold.
 */
export function exportProblems(doc) {
  if (!Array.isArray(doc?.resources) || !Array.isArray(doc?.organizations)) {
    return ['The file needs two lists, resources and organizations.'];
  }
  const problems = [];
  const rows = [...doc.resources, ...doc.organizations];
  const once = (what, values) => {
    const twice = values.filter((v, i) => v !== undefined && values.indexOf(v) !== i);
    for (const v of new Set(twice)) problems.push(`${what} is listed twice: ${v}`);
  };
  for (const list of [doc.resources, doc.organizations]) {
    once(
      'An id',
      list.map((r) => r.external_id),
    );
  }
  once(
    'A link',
    doc.resources.map((r) => r.url),
  );
  for (const r of rows) {
    if (!r.external_id) problems.push(`A row has no external_id: ${r.title ?? r.name}`);
    if (/[^\s@/]+@[^\s@/]+\.[a-z]{2,}/i.test(JSON.stringify(r))) {
      problems.push(`${r.external_id}: holds an email address`);
    }
  }
  for (const r of doc.resources) {
    if (!r.title?.trim()) problems.push(`${r.external_id}: no title`);
    if (!TYPES.includes(r.type)) problems.push(`${r.external_id}: unknown type ${r.type}`);
    if (!/^https:\/\/\S+$/.test(r.url ?? '')) problems.push(`${r.external_id}: not an https link`);
    const langs = r.languages ?? [];
    if (!Array.isArray(langs)) {
      problems.push(`${r.external_id}: languages is not a list`);
      continue;
    }
    const odd = langs.filter((l) => !LANGUAGES.includes(l));
    if (odd.length) problems.push(`${r.external_id}: unknown language ${odd.join(', ')}`);
  }
  return problems;
}
