// Merging stops while main is red (.agents/scripts/pre-merge.mjs), and one command takes a merge
// back (.agents/scripts/undo.mjs).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
let dir;
let runs;

const sh = (cwd, command, args, env = {}) => {
  const res = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
      ...env,
    },
  });
  return { status: res.status, out: res.stdout + res.stderr };
};
const work = () => path.join(dir, 'work');
const git = (...args) => {
  const res = sh(work(), 'git', args);
  if (res.status !== 0) throw new Error(res.out);
  return res.out.trim();
};
const read = (file) => fs.readFileSync(path.join(work(), file), 'utf8');
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(work(), file)), { recursive: true });
  fs.writeFileSync(path.join(work(), file), text);
};
/** What a squash merge leaves on main. */
const merge = (subject, files) => {
  git('checkout', '-q', 'main');
  for (const [file, text] of Object.entries(files)) {
    if (text === null) git('rm', '-q', file);
    else write(file, text);
  }
  git('add', '-A');
  git('commit', '-qm', subject);
  git('push', '-q', 'origin', 'main');
  return git('rev-parse', 'HEAD');
};
const undo = (...args) => sh(work(), process.execPath, ['.agents/scripts/undo.mjs', ...args]);
const preMerge = (...args) => {
  fs.writeFileSync(path.join(dir, 'runs.json'), JSON.stringify({ workflow_runs: runs }));
  return sh(work(), process.execPath, ['.agents/scripts/pre-merge.mjs', ...args]);
};
const run = (status, conclusion, message = 'feat: a (#1)') => ({
  status,
  conclusion,
  head_sha: 'abcdef0123456789',
  head_commit: { message },
  html_url: 'https://github.com/o/r/actions/runs/1',
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(
    path.join(dir, 'bin/gh'),
    `#!/bin/sh\n[ -f ${dir}/runs.json ] && cat ${dir}/runs.json || { echo "HTTP 403" >&2; exit 1; }\n`,
    { mode: 0o755 },
  );
  sh(dir, 'git', ['init', '-q', '--bare', '-b', 'main', 'origin.git']);
  sh(dir, 'git', ['clone', '-q', path.join(dir, 'origin.git'), 'work']);
  git('checkout', '-qB', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  for (const folder of ['.agents/scripts', 'tools/db']) {
    fs.cpSync(path.join(root, folder), path.join(work(), folder), { recursive: true });
  }
  merge('start', {
    'package.json': '{"type":"commonjs"}',
    'packages/a/src/sum.js': 'module.exports = (a, b) => a + b;\n',
    'packages/a/src/old.js': 'module.exports = 1;\n',
    'packages/a/sum.test.js':
      "if (require('./src/sum')(1, 2) !== 3) { console.log('red'); process.exit(1); }\n",
    'packages/kernel/src/database.types.ts': 'export type A = 1;\n',
    'supabase/migrations/0001_a.sql': 'select 1;\n',
    'supabase/tests/a.sql': 'one\n',
  });
  runs = [run('completed', 'success')];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('main breaks, merging stops, one command repairs it', () => {
  const good = git('rev-parse', 'main^{tree}');
  merge('feat: faster sums (#7)', {
    'packages/a/src/sum.js': 'module.exports = (a, b) => a - b;\n',
    'packages/a/src/new.js': 'module.exports = 2;\n',
    'packages/a/src/old.js': null,
  });
  const works = () => sh(work(), process.execPath, ['packages/a/sum.test.js']).status;
  expect(works()).toBe(1);

  runs = [run('completed', 'failure', 'feat: faster sums (#7)')];
  git('checkout', '-qb', 'claude/other');
  expect(preMerge()).toEqual({
    status: 1,
    out: expect.stringContaining('main is red since abcdef0 "feat: faster sums (#7)"'),
  });

  expect(undo('7')).toMatchObject({ status: 0 });
  expect(git('branch', '--show-current')).toBe('claude/undo-7');
  expect(git('rev-parse', 'HEAD^{tree}')).toBe(good);
  expect(git('log', '-1', '--format=%s')).toBe('revert: feat: faster sums (#7)');
  expect(works()).toBe(0);
  expect(preMerge('--repairs-main')).toEqual({
    status: 0,
    out: expect.stringContaining('merges as its repair'),
  });
});

test('a migration that merged stays, with its tests and types', () => {
  const commit = merge('feat: b (#8)', {
    'supabase/migrations/0002_b.sql': 'select 2;\n',
    'supabase/tests/a.sql': 'two\n',
    'supabase/functions/x/index.ts': 'x\n',
    'packages/kernel/src/database.types.ts': 'export type A = 2;\n',
    'packages/a/src/sum.js': 'changed\n',
  });
  const { status, out } = undo(commit.slice(0, 9));
  expect(status).toBe(0);
  expect(read('supabase/migrations/0002_b.sql')).toBe('select 2;\n');
  expect(read('supabase/tests/a.sql')).toBe('two\n');
  expect(read('packages/kernel/src/database.types.ts')).toBe('export type A = 2;\n');
  expect(read('packages/a/src/sum.js')).toContain('a + b');
  expect(out).toContain('0002_b.sql stays');
  expect(out).toContain('run the `functions` job');
  expect(git('status', '--porcelain')).toBe('');
});

test('a merge that only changed the database leaves an empty branch and says so', () => {
  merge('feat: c (#9)', { 'supabase/migrations/0002_c.sql': 'select 2;\n' });
  const head = git('rev-parse', 'main');
  expect(undo('#9').out).toContain('only changed the database');
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

test('when later merges changed the same lines, it names them and leaves everything as it was', () => {
  merge('feat: d (#10)', { 'packages/a/src/sum.js': 'd\n' });
  merge('feat: e (#11)', { 'packages/a/src/sum.js': 'e\n' });
  git('checkout', '-qb', 'claude/mine');
  const { status, out } = undo('10');
  expect(status).toBe(1);
  expect(out).toContain('packages/a/src/sum.js');
  expect(out).toContain('feat: e (#11)');
  expect(git('branch', '--show-current')).toBe('claude/mine');
  expect(git('status', '--porcelain')).toBe('');
  expect(git('branch', '--list', 'claude/undo-10')).toBe('');
});

test('a file that has another name by now is still found, with the merges that touched it', () => {
  const text = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('');
  merge('start 2', { 'packages/a/src/f.js': text });
  merge('feat: move (#20)', {
    'packages/a/src/f.js': null,
    'packages/a/src/g.js': text.replace('line 9', 'nine'),
  });
  merge('feat: again (#21)', { 'packages/a/src/g.js': text.replace('line 9', 'NINE') });
  const { status, out } = undo('20');
  expect([status, out]).toEqual([1, expect.stringContaining('feat: again (#21)')]);
});

test('a database test that a later merge renamed stays as it is', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('');
  merge('start 2', { 'supabase/tests/old.sql': lines });
  merge('feat: b (#22)', {
    'supabase/migrations/0002_b.sql': 'select 2;\n',
    'supabase/tests/old.sql': lines.replace('line 9', 'nine'),
    'packages/a/src/new.js': 'b\n',
  });
  merge('test: rename (#23)', {
    'supabase/tests/old.sql': null,
    'supabase/tests/new.sql': lines.replace('line 9', 'nine'),
  });
  expect(undo('22').status).toBe(0);
  expect(read('supabase/tests/new.sql')).toContain('nine');
  expect(git('diff', '--name-only', 'main', 'HEAD')).toBe('packages/a/src/new.js');
});

test('a migration that a merge edited stays edited', () => {
  merge('fix: edited (#24)', {
    'supabase/migrations/0001_a.sql': 'select 9;\n',
    'packages/a/src/new.js': 'b\n',
  });
  expect(undo('24').status).toBe(0);
  expect(read('supabase/migrations/0001_a.sql')).toBe('select 9;\n');
});

test('it never says that it undid what it did not', () => {
  merge('feat: f (#30)', { 'f.md': 'f\n' });
  merge('revert: feat: f (#30) (#31)', { 'f.md': null });
  git('checkout', '-qb', 'claude/mine');
  const asBefore = () => {
    expect(git('branch', '--show-current')).toBe('claude/mine');
    expect(git('status', '--porcelain')).toBe('');
    expect(git('branch', '--list', 'claude/undo-*')).toBe('');
  };
  expect(undo('30')).toEqual({ status: 1, out: expect.stringContaining('Nothing to take back') });
  asBefore();
  merge('test: g (#34)', { 'supabase/tests/g.sql': 'g\n' });
  merge('revert: g (#35)', { 'supabase/tests/g.sql': null });
  git('checkout', '-q', 'claude/mine');
  expect(undo('34')).toEqual({ status: 1, out: expect.stringContaining('Nothing to take back') });
  asBefore();
  // A hook that refuses the commit.
  write('../hooks/pre-commit', '#!/bin/sh\necho no >&2; exit 1\n');
  fs.chmodSync(path.join(dir, 'hooks/pre-commit'), 0o755);
  git('config', 'core.hooksPath', path.join(dir, 'hooks'));
  expect(undo('31')).toEqual({ status: 1, out: expect.stringContaining("couldn't commit") });
  asBefore();
});

test('a copy of your own is never overwritten', () => {
  merge('start 2', { 'local.txt': 'shared\n' });
  merge('chore: keep it local (#32)', { 'local.txt': null, '.gitignore': 'local.txt\n' });
  write('local.txt', 'mine\n');
  expect(undo('32')).toEqual({ status: 1, out: expect.stringContaining('Move them first') });
  expect(read('local.txt')).toBe('mine\n');
});

test('it works from any folder', () => {
  merge('feat: b (#33)', { 'supabase/migrations/0002_b.sql': 'select 2;\n', 'f.md': 'f\n' });
  const from = path.join(work(), 'supabase');
  expect(sh(from, process.execPath, ['../.agents/scripts/undo.mjs', '33']).status).toBe(0);
  expect(read('supabase/migrations/0002_b.sql')).toBe('select 2;\n');
  expect(fs.existsSync(path.join(work(), 'f.md'))).toBe(false);
});

test('it takes the merge that is named and nothing else', () => {
  merge('feat: f (#1)', { 'f.md': 'f\n' });
  merge('docs: about #1 and (#1) again (#12)', { 'g.md': 'g\n' });
  expect(undo('1').status).toBe(0);
  expect(fs.existsSync(path.join(work(), 'g.md'))).toBe(true);
  git('checkout', '-q', 'main');
  for (const [args, message] of [
    [[], 'Usage'],
    [['1', '2'], 'Usage'],
    [['99'], 'Nothing on main is pull request #99'],
    [['abc'], 'Nothing on main is abc'],
    [['1'], 'a branch claude/undo-1 already'],
  ]) {
    expect(undo(...args)).toEqual({ status: 1, out: expect.stringContaining(message) });
  }
  write('f.md', 'mine\n');
  expect(undo('12').out).toContain('never stashes');
  expect(read('f.md')).toBe('mine\n');
});

test.each([
  ['a green main', () => [run('completed', 'success')], 0, 'safe to merge'],
  [
    'a merge whose checks still run on a green main',
    () => [run('in_progress', null), run('completed', 'success')],
    0,
    "main's checks still run",
  ],
  [
    'a red main with a later merge still running',
    () => [run('queued', null), run('completed', 'failure')],
    1,
    'main is red',
  ],
  [
    'a stopped run over a red one',
    () => [run('completed', 'cancelled'), run('completed', 'timed_out')],
    1,
    'main is red',
  ],
  [
    'a red run that a later one repaired',
    () => [run('completed', 'success'), run('completed', 'failure')],
    0,
    'safe to merge',
  ],
  [
    'a red run that somebody started again',
    () => [{ ...run('in_progress', null), run_attempt: 2 }, run('completed', 'success')],
    1,
    'until its second run is done',
  ],
  [
    'a stopped run over a green one',
    () => [run('completed', 'cancelled'), run('completed', 'success')],
    1,
    'main is red since',
  ],
  ['no finished run', () => [run('in_progress', null)], 1, 'no finished CI run'],
])('before a merge, %s', (_, list, status, message) => {
  runs = list();
  expect(preMerge()).toEqual({ status, out: expect.stringContaining(message) });
});

test("a merge waits when main's checks can't be read, and repairing main skips only that check", () => {
  expect(sh(work(), process.execPath, ['.agents/scripts/pre-merge.mjs'])).toEqual({
    status: 1,
    out: expect.stringContaining('HTTP 403'),
  });
  expect(
    sh(work(), process.execPath, ['.agents/scripts/pre-merge.mjs', '--repairs-main']).status,
  ).toBe(1);
  runs = [run('completed', 'failure')];
  merge('feat: n (#13)', { 'supabase/migrations/0002_n.sql': 'select 2;\n' });
  git('checkout', '-qb', 'late', 'main~1');
  write('supabase/migrations/0002_late.sql', 'select 3;\n');
  git('add', '-A');
  git('commit', '-qm', 'late');
  expect(preMerge('--repairs-main')).toEqual({
    status: 1,
    out: expect.stringContaining('number the new migration above'),
  });
});
