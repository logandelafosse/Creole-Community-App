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

  it('finds nothing wrong with the file in the repo', () => {
    const file = fs.readFileSync(path.join(root, 'data/library/nouzot.json'), 'utf8');
    const doc = JSON.parse(file);
    expect(lib('exportProblems', doc)).toEqual([]);
    expect(doc.resources.length).toBeGreaterThan(200);
  });
});
