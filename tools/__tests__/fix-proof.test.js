const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

/** Calls a function of the ESM library in a child Node process. */
function call(fn, ...args) {
  const lib = path.join(root, 'tools/ci/fix-proof-lib.mjs');
  const code = `import * as lib from ${JSON.stringify(lib)};
    process.stdout.write(JSON.stringify(lib[${JSON.stringify(fn)}](...${JSON.stringify(args)}) ?? null));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

describe('what counts as a test', () => {
  test.each([
    ['supabase/tests/051_moderation_limits.test.sql', { run: 'database' }],
    ['supabase/functions/_shared/body_test.ts', { run: 'functions' }],
    ['apps/mobile/__tests__/app-gate.test.ts', { run: 'jest' }],
    ['tools/__tests__/pr-gates.test.js', { run: 'jest' }],
    // What tests lean on stays new beside the old code.
    ['supabase/tests/_helpers.sql', {}],
    ['scripts/db/local-shim.sql', {}],
    ['packages/feedback/src/__tests__/fakes.ts', {}],
    ['supabase/functions/sync-sources/fixtures/feed.xml', {}],
    ['tools/jest/setup.js', {}],
    ['packages/content/src/index.ts', null],
    ['supabase/migrations/0110_limits_one_step.sql', null],
    ['scripts/db/test-local.sh', null],
  ])('%s', (file, kind) => expect(call('testKind', file)).toEqual(kind));
});

describe('a fix without such a test says why', () => {
  test.each([
    ['No failing test: it needs two connections at once.', 'it needs two connections at once.'],
    ['- **No failing test:** only a phone shows it', 'only a phone shows it'],
    ['text\r\nNo failing test: only a phone shows it\r\nmore', 'only a phone shows it'],
    ['No failing test:', null],
    ['No failing test: n/a', null],
    ['No failing test: TBD', null],
    ['<!-- No failing test: it needs two connections -->', null],
    ['There is no failing test: sorry about that one', null],
    [undefined, null],
  ])('%j', (body, reason) => expect(call('withoutTest', body)).toBe(reason));
});

describe('the results of a run', () => {
  test('pgTAP and Deno, with a file that stops halfway', () => {
    const output = [
      '1..4',
      'ok 1 - a member can post',
      "not ok 2 - a visitor can't",
      'ok 3 # SKIP no Vault here',
      'psql:a.test.sql:9: ERROR:  function api.x() does not exist',
    ].join('\n');
    expect(call('readTap', output, 'a.test.sql')).toEqual([
      { file: 'a.test.sql', name: 'a member can post', state: 'passed' },
      { file: 'a.test.sql', name: "a visitor can't", state: 'failed' },
      {
        file: 'a.test.sql',
        state: 'stopped',
        why: 'a.test.sql:9: ERROR:  function api.x() does not exist',
      },
    ]);
    expect(call('readTap', '', 'b_test.ts')).toEqual([
      { file: 'b_test.ts', state: 'stopped', why: 'no result' },
    ]);
  });

  const failed = { file: 'a', name: 'x', state: 'failed', why: 'Expected 1' };
  const passed = { file: 'a', name: 'x', state: 'passed' };
  const stopped = { file: 'a', state: 'stopped', why: 'Cannot find module' };
  const proof = (old, now) => call('proofFrom', { old, now });

  test('one test that fails before and passes after is enough', () => {
    const { ok, lines } = proof([failed, { ...passed, name: 'y' }, stopped], [passed]);
    expect(ok).toBe(true);
    expect(lines).toEqual([expect.stringContaining('(1):'), '- a: x (Expected 1)']);
  });

  test('nothing else is', () => {
    const said = (old, now) => {
      const { ok, lines } = proof(old, now);
      expect(ok).toBe(false);
      return lines.join('\n');
    };
    expect(said([passed], [passed])).toContain('passes on the old code too');
    expect(said([stopped], [passed])).toMatch(/never ran there:\n- a: Cannot find module/);
    expect(said([failed], [failed])).toContain("don't pass on the new code");
    // The same name in another file is another test.
    expect(said([failed], [{ ...passed, file: 'b' }])).toContain('passes on the old code too');
  });
});

describe('on a small project of its own', () => {
  let dir;
  const git = (...args) => {
    const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    if (res.status !== 0) throw new Error(res.stderr);
    return res.stdout.trim();
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const doubles = (n, name = 'doubles') =>
    `const { double } = require('../a');\ntest('${name} ${n}', () => expect(double(${n})).toBe(${2 * n}));\n`;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-proof-test-'));
    git('init', '-q', '-b', 'main');
    for (const file of ['fix-proof.mjs', 'fix-proof-lib.mjs', 'fix-proof-reporter.js']) {
      write(`tools/ci/${file}`, fs.readFileSync(path.join(root, 'tools/ci', file), 'utf8'));
    }
    write(
      '.agents/scripts/lib/repo.mjs',
      fs.readFileSync(path.join(root, '.agents/scripts/lib/repo.mjs')),
    );
    write('package.json', '{"jest":{"transform":{}}}');
    write('.gitignore', 'node_modules\n');
    write('src/a.js', 'exports.double = (n) => n + 2;\n');
    write('src/__tests__/a.test.js', doubles(2));
    fs.symlinkSync(
      fs.realpathSync(path.join(root, 'node_modules')),
      path.join(dir, 'node_modules'),
    );
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Runs the check on a branch with these files changed, with this description. */
  function check(files, body = '') {
    git('checkout', '-q', '--detach', 'origin/main');
    for (const [file, text] of Object.entries(files)) write(file, text);
    git('add', '-A');
    git('commit', '-qm', 'fix');
    write('.git/event.json', JSON.stringify({ pull_request: { body, base: { ref: 'main' } } }));
    const env = { ...process.env, GITHUB_EVENT_PATH: path.join(dir, '.git/event.json') };
    delete env.GITHUB_STEP_SUMMARY;
    const res = spawnSync(process.execPath, ['tools/ci/fix-proof.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      env,
    });
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
    return { status: res.status, out: res.stdout + res.stderr };
  }
  const fixed = { 'src/a.js': 'exports.double = (n) => n * 2;\n' };

  test('a test that shows the problem passes, and is named', () => {
    const { status, out } = check({
      ...fixed,
      'src/__tests__/a.test.js': doubles(2) + doubles(3).split('\n')[1],
    });
    expect(out).toContain('- src/__tests__/a.test.js: doubles 3 (');
    expect(out).not.toContain('doubles 2');
    expect(status).toBe(0);
  });

  test('a test that would have passed anyway does not', () => {
    const { status, out } = check({
      ...fixed,
      'src/__tests__/b.test.js': doubles(2, 'still doubles'),
    });
    expect(out).toContain('passes on the old code too');
    expect(status).toBe(1);
  });

  test('nor does a test of something that is only new', () => {
    const { status, out } = check({
      'src/b.js': 'exports.triple = (n) => n * 3;\n',
      'src/__tests__/b.test.js':
        "const { triple } = require('../b');\ntest('t', () => expect(triple(1)).toBe(3));\n",
    });
    expect(out).toMatch(/never ran there:\n- src\/__tests__\/b\.test\.js: Cannot find module/);
    expect(status).toBe(1);
  });

  test('a fix with no test needs a reason', () => {
    expect(check(fixed)).toEqual({ status: 1, out: expect.stringContaining('changes no test') });
    const reason = 'No failing test: only a phone shows it ##[error]';
    expect(check(fixed, reason)).toEqual({
      status: 0,
      out: expect.stringContaining('why: only a phone shows it ## [error]'),
    });
  });
});

test('the workflow gives the pull request nothing to take', () => {
  const text = fs.readFileSync(path.join(root, '.github/workflows/fix-proof.yml'), 'utf8');
  expect(text).toMatch(/^on:\n {2}pull_request:\n/m);
  expect(text).toMatch(/^permissions:\n {2}contents: read\n\n/m);
  expect(text).not.toMatch(/secrets\.|github\.token/);
  // The title is compared, never put into a command.
  expect(text.match(/pull_request\.title/g)).toHaveLength(3);
  expect(text).toMatch(/^ {4}if: startsWith\(github\.event\.pull_request\.title/m);
});
