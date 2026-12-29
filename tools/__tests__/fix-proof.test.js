const { spawn, spawnSync } = require('node:child_process');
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
    ['<!-- x --> y\n<!--\nNo failing test: it needs two connections', null],
    ['<!-- x -->\nNo failing test: only a phone shows it', 'only a phone shows it'],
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
      '# Failed test 2: "a visitor can\'t"',
      '#         have: 1',
      '#         want: 2',
      'ok 3 # SKIP no Vault here',
      'psql:a.test.sql:9: ERROR:  function api.x() does not exist',
    ].join('\n');
    expect(call('readTap', output, 'a.test.sql')).toEqual([
      { file: 'a.test.sql', name: 'a member can post', state: 'passed' },
      { file: 'a.test.sql', name: "a visitor can't", state: 'failed', why: 'have: 1, want: 2' },
      {
        file: 'a.test.sql',
        state: 'stopped',
        why: 'a.test.sql:9: ERROR:  function api.x() does not exist',
      },
    ]);
    const deno =
      'not ok 1 - reads\n  ---\n  {"message":"Error: \\u001b[31mboom\\nat x","severity":"fail"}\n  ...\n\u001b[31merror\u001b[0m: Test failed\n';
    expect(call('readTap', deno, 'b_test.ts')).toEqual([
      { file: 'b_test.ts', name: 'reads', state: 'failed', why: 'Error: boom' },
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

  test('so is a file that never ends on the old code', () => {
    const hung = { file: 'a', state: 'hung', why: 'still running' };
    expect(proof([hung], [passed]).ok).toBe(true);
    expect(proof([hung], [passed, { ...failed, name: 'y' }]).ok).toBe(false);
    expect(proof([hung], [hung]).ok).toBe(false);
    expect(proof([hung], [{ ...passed, state: 'todo' }]).ok).toBe(false);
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
    // One of two tests with this name always fails; a test still to be written doesn't matter.
    expect(said([failed], [passed, failed])).toContain("don't pass on the new code");
    expect(said([passed], [passed, { ...passed, name: 'later', state: 'todo' }])).toContain(
      'old code too',
    );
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

  test('the old code is whole: a folder is a file again, and git knows no new file', () => {
    const known = `const { execFileSync } = require('node:child_process');
      const fs = require('node:fs');
      test('no file is missing', () => {
        const files = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).trim().split('\\n');
        expect(files.filter((f) => !fs.existsSync(f))).toEqual([]);
      });`;
    fs.rmSync(path.join(dir, 'src/a.js'));
    const { status, out } = check({
      'src/a.js/index.js': fixed['src/a.js'],
      'src/__tests__/files.test.js': known,
    });
    expect(out).toContain('passes on the old code too');
    expect(status).toBe(1);
    fs.rmSync(path.join(dir, 'src/a.js'), { recursive: true });
    git('checkout', '-q', '--force', '--detach', 'origin/main');
  });

  test('a test upset by the run before it shows nothing', () => {
    const mark = path.join(dir, '.git/mark');
    const once = `const fs = require('node:fs');
      test('runs once', () => {
        const again = fs.existsSync(${JSON.stringify(mark)});
        fs.writeFileSync(${JSON.stringify(mark)}, '');
        expect(again).toBe(false);
      });`;
    const { status, out } = check({ ...fixed, 'src/__tests__/once.test.js': once });
    expect(out).toContain("don't pass on the new code");
    expect(status).toBe(1);
  });

  test('stops when told to, and leaves nothing behind', async () => {
    const slow = "test('slow', () => new Promise((done) => setTimeout(done, 20_000)), 30_000);\n";
    git('checkout', '-q', '--detach', 'origin/main');
    write('src/__tests__/slow.test.js', slow);
    git('add', '-A');
    git('commit', '-qm', 'fix');
    const tmp = path.join(dir, '.git/tmp');
    fs.mkdirSync(tmp);
    const env = { ...process.env, TMPDIR: tmp };
    delete env.GITHUB_EVENT_PATH;
    // A group of its own, so that the signal reaches Jest too, as Ctrl-C does.
    const child = spawn(process.execPath, ['tools/ci/fix-proof.mjs'], {
      cwd: dir,
      env,
      detached: true,
      stdio: 'ignore',
    });
    const ended = new Promise((resolve) => child.on('exit', resolve));
    // Both folders are there: the first run has started, or is about to.
    const ready = () =>
      fs
        .readdirSync(tmp)
        .some((name) => fs.existsSync(path.join(tmp, name, 'now/node_modules/@kv')));
    while (!ready()) await new Promise((resolve) => setTimeout(resolve, 50));
    process.kill(-child.pid, 'SIGINT');
    expect(await ended).toBe(2);
    expect(fs.readdirSync(tmp).filter((name) => name.startsWith('fix-proof-'))).toEqual([]);
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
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
