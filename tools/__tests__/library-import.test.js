const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

// library-lib is ESM; run it in a child Node process and return the JSON result.
function lib(fn, arg) {
  const mod = path.join(root, 'tools/db/library-lib.mjs');
  const code = `import * as m from ${JSON.stringify(mod)};
    import { readFileSync } from 'node:fs';
    const arg = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](arg)));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    input: JSON.stringify(arg),
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const row = (over) => ({
  external_id: 'r1',
  title: 'A title',
  type: 'book',
  url: 'https://example.com/1',
  ...over,
});
const problems = (...resources) => lib('exportProblems', { resources, organizations: [] });

describe('library import', () => {
  it('reads the project, a file and a confirmation', () => {
    expect(lib('parseImportArgs', ['--env', 'dev'])).toEqual({
      env: 'dev',
      file: 'data/library/nouzot.json',
    });
    expect(
      lib('parseImportArgs', ['--env', 'prod', '--file', 'x.json', '--confirm', 'ref']),
    ).toEqual({ env: 'prod', file: 'x.json', confirm: 'ref' });
    for (const argv of [[], ['--env', 'staging'], ['--env'], ['--what', 'x', '--env', 'dev']]) {
      expect(lib('parseImportArgs', argv).error).toMatch(/Usage/);
    }
  });

  it('names what is wrong with an export', () => {
    expect(lib('exportProblems', { resources: [] })[0]).toMatch(/two lists/);
    expect(problems(row(), row({ url: 'https://example.com/2' }))).toEqual([
      'An id is listed twice: r1',
    ]);
    expect(problems(row(), row({ external_id: 'r2' }))).toEqual([
      'A link is listed twice: https://example.com/1',
    ]);
    expect(
      problems(row({ title: ' ', type: 'shop', url: 'http://example.com', languages: ['fr'] })),
    ).toEqual([
      'r1: no title',
      'r1: unknown type shop',
      'r1: not an https link',
      'r1: unknown language fr',
    ]);
    expect(problems(row({ description: 'Write to someone@example.com' }))).toEqual([
      'r1: holds an email address',
    ]);
    expect(problems(row({ url: 'https://www.youtube.com/@someone' }))).toEqual([]);
  });

  it('says which row has languages that are not a list', () => {
    expect(problems(row({ languages: 'kouri_vini' }))).toEqual(['r1: languages is not a list']);
  });

  it('finds nothing wrong with the file in the repo', () => {
    const file = fs.readFileSync(path.join(root, 'data/library/nouzot.json'), 'utf8');
    const doc = JSON.parse(file);
    expect(lib('exportProblems', doc)).toEqual([]);
    expect(doc.resources.length).toBeGreaterThan(200);
  });

  it('lists every podcast as one', () => {
    const file = fs.readFileSync(path.join(root, 'data/library/nouzot.json'), 'utf8');
    const { resources } = JSON.parse(file);
    const shows = resources.filter(
      (r) =>
        /^https:\/\/(open\.spotify\.com\/(show|episode)|podcasts\.apple\.com)\//.test(r.url) ||
        /^podcast/i.test(r.description ?? ''),
    );
    expect(shows.map((r) => r.external_id)).toEqual(
      expect.arrayContaining([
        'pr-louisiane-podcast',
        'pd-polyglot-kinda',
        'pd-ki-nou-ye',
        'pd-bonjour-louisiane',
        'pd-charrer-veiller',
        'pd-louisiane-en-vers',
      ]),
    );
    expect(shows.filter((r) => r.type !== 'podcast')).toEqual([]);
  });

  it('has something to learn each language with', () => {
    const file = fs.readFileSync(path.join(root, 'data/library/nouzot.json'), 'utf8');
    const learning = JSON.parse(file).resources.filter((r) => r.type === 'learning');
    for (const language of ['kouri_vini', 'louisiana_french', 'louisiana_spanish']) {
      expect(learning.some((r) => r.languages?.includes(language))).toBe(true);
    }
  });
});

// What needs a database (all or nothing, no duplicates, announcing on) is
// checked by scripts/db/test-library-import.sh, which npm run db:test runs.
describe('import-library.mjs', () => {
  const REF = 'abcdefghijklmnopqrst';
  const OTHER = 'zzzzzzzzzzzzzzzzzzzz';
  const direct = (ref) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;
  const run = (args, env) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/db/import-library.mjs'), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
      input: '',
    });

  it('stops on prod without the right confirmation, before connecting', () => {
    const env = { SUPABASE_PROD_REF: REF, SUPABASE_PROD_DB_URL: direct(REF) };
    for (const more of [[], ['--confirm', OTHER]]) {
      const res = run(['--env', 'prod', ...more], env);
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/Nothing was loaded. Stopped: prod needs the prod project ref/);
      expect(res.stdout + res.stderr).not.toContain('s3cret');
    }
  });

  it('refuses a dev URL that points at another project', () => {
    const res = run(['--env', 'dev'], {
      SUPABASE_DEV_REF: REF,
      SUPABASE_DEV_DB_URL: direct(OTHER),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/points at project/);
    expect(res.stderr).not.toContain('s3cret');
  });
});
