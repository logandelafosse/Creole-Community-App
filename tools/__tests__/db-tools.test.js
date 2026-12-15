const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

// The db tools are ESM; run them in a child Node process and return the JSON result.
function call(file, fn, ...args) {
  const mod = path.join(root, 'tools/db', file);
  const code = `import * as m from ${JSON.stringify(mod)};
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const tap = (output) => call('tap.mjs', 'checkTap', output);
const migrations = (nameStatus) => call('check-migrations.mjs', 'migrationProblems', nameStatus);

describe('checkTap', () => {
  it('passes a full plan', () => {
    expect(tap('1..2\nok 1 - a\nok 2 - b\n')).toMatchObject({ ok: true, planned: 2, ran: 2 });
  });

  it('fails on not ok', () => {
    expect(tap('1..1\nnot ok 1 - a\n').ok).toBe(false);
  });

  it('allows a not ok marked TODO', () => {
    expect(tap('1..1\nnot ok 1 - a # TODO later\n').ok).toBe(true);
  });

  it('fails on ERROR lines', () => {
    expect(tap('1..1\nok 1 - a\npsql:x.sql:3: ERROR:  boom\n').ok).toBe(false);
  });

  it('fails on a wrong plan count', () => {
    const r = tap('1..3\nok 1 - a\nok 2 - b\n');
    expect(r.ok).toBe(false);
    expect(r.problems).toContain('Planned 3 tests but ran 2.');
  });

  it('fails when there is no plan', () => {
    expect(tap('ok 1 - a\n').ok).toBe(false);
  });
});

describe('migrationProblems', () => {
  it('allows a new, well-named migration', () => {
    expect(migrations('A\tsupabase/migrations/0002_groups.sql\n')).toEqual([]);
  });

  it('rejects a badly named new migration', () => {
    expect(migrations('A\tsupabase/migrations/groups.sql\n')).toHaveLength(1);
  });

  it('rejects editing, deleting or renaming an existing migration', () => {
    expect(migrations('M\tsupabase/migrations/0001_kernel.sql')).toHaveLength(1);
    expect(migrations('D\tsupabase/migrations/0001_kernel.sql')).toHaveLength(1);
    expect(
      migrations('R100\tsupabase/migrations/0001_kernel.sql\tsupabase/migrations/0001_core.sql'),
    ).toHaveLength(1);
  });

  it('ignores files outside the migrations folder', () => {
    expect(migrations('M\tsupabase/tests/001_harness.test.sql')).toEqual([]);
  });
});
