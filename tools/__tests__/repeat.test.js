// The nightly repeat (tools/repeat/, .github/workflows/repeat.yml) names each test that
// fails at random and how often, and never calls a broken run a clean one.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lib = require('../repeat/results.js');

const root = path.resolve(__dirname, '..', '..');
let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repeat-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const suite = (file, tests, extra = {}) => ({
  name: path.join('/repo', file),
  status: tests.some(([, ok]) => !ok) ? 'failed' : 'passed',
  assertionResults: tests.map(([fullName, ok, message]) => ({
    fullName,
    status: ok ? 'passed' : 'failed',
    failureMessages: message ? [message] : [],
  })),
  ...extra,
});

/** Runs repeat.mjs with a stand-in for npx or bash that runs `script` with $N set to the run. */
function repeat(kind, times, script) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const name = kind === 'jest' ? 'npx' : 'bash';
  fs.writeFileSync(
    path.join(bin, name),
    `#!/bin/sh\nN=$(cat "${dir}/n" 2>/dev/null || echo 0); N=$((N + 1)); echo $N > "${dir}/n"\n${script}\n`,
    { mode: 0o755 },
  );
  const out = path.join(dir, 'out');
  const run = spawnSync(
    process.execPath,
    [path.join(root, 'tools/repeat/repeat.mjs'), kind, times, out],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REPEAT_LIMIT: '2' },
    },
  );
  const file = path.join(out, 'results.json');
  return {
    ...run,
    results: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
  };
}

describe('reading a run', () => {
  test('a Jest report gives each failed test with its file and message, without colours', () => {
    const report = {
      testResults: [
        suite('a.test.ts', [
          ['one works', true],
          ['two works', false, '\u001b[31mExceeded timeout\u001b[39m'],
        ]),
        suite('b.test.ts', [], { status: 'failed', message: 'Cannot find module' }),
      ],
    };
    expect(lib.jestFailures(report, '/repo')).toEqual([
      { test: 'a.test.ts: two works', message: 'Exceeded timeout' },
      { test: 'b.test.ts: the file did not run', message: 'Cannot find module' },
    ]);
  });

  test('the database output gives each failed file with what went wrong in it', () => {
    const text = [
      'ok   supabase/tests/001_a.test.sql (3 tests)',
      'FAIL supabase/tests/002_b.test.sql',
      'ok 1 - fine',
      'not ok 2 - broken',
      '#         have: 1',
      '#         want: 2',
      'psql:supabase/tests/002_b.test.sql:9: ERROR:  duplicate key',
      '  - Planned 5 tests but ran 2.',
      'ok   supabase/tests/003_c.test.sql (1 tests)',
      'not ok 9 - belongs to no failed file',
    ].join('\n');
    expect(lib.tapFailures(text)).toEqual([
      {
        test: 'supabase/tests/002_b.test.sql',
        message:
          'not ok 2 - broken\n#         have: 1\n#         want: 2\n' +
          'psql:supabase/tests/002_b.test.sql:9: ERROR:  duplicate key\n  - Planned 5 tests but ran 2.\n',
      },
    ]);
  });
});

describe('repeating a suite', () => {
  const answer = (failing) =>
    `for a in "$@"; do last="$a"; done\nif ${failing}; then S=failed; C=1; else S=passed; C=0; fi\n` +
    `echo "{\\"testResults\\":[{\\"name\\":\\"${root}/x.test.ts\\",\\"status\\":\\"$S\\",` +
    `\\"assertionResults\\":[{\\"fullName\\":\\"x\\",\\"status\\":\\"$S\\",\\"failureMessages\\":[\\"no\\"]}]}]}" > "$last"\nexit $C`;

  test('a test that fails in one run of four is named with its count', () => {
    const { status, results } = repeat('jest', '4', answer('[ $N = 3 ]'));
    expect(status).toBe(1);
    expect(results).toEqual({
      suite: 'jest',
      times: 4,
      failed: [{ test: 'x.test.ts: x', count: 1, message: 'no' }],
    });
  });

  test('when every run passes it passes, with nothing named', () => {
    const { status, results } = repeat('jest', '3', answer('false'));
    expect(status).toBe(0);
    expect(results.failed).toEqual([]);
  });

  test.each(['jest', 'db'])('a %s run that breaks before any test is a failure', (kind) => {
    const { status, results } = repeat(
      kind,
      '2',
      '[ $N = 1 ] && { seq 1 90 >&2; echo boom >&2; exit 7; }\nexit 0',
    );
    expect(status).toBe(1);
    expect(results.failed.map((f) => f.test)).toContain('the run itself, outside any test');
    expect(results.failed.at(-1).message).toContain('boom');
  });

  test('a run that hangs is stopped, counts as failed, and keeps what earlier runs found', () => {
    const { status, results } = repeat(
      'db',
      '2',
      'case $N in 1) echo "FAIL supabase/tests/a.sql"; exit 1;; *) sleep 60;; esac',
    );
    expect(status).toBe(1);
    expect(results.times).toBe(2);
    expect(results.failed.map((f) => f.test)).toEqual([
      'supabase/tests/a.sql',
      'the run itself, outside any test',
    ]);
    expect(results.failed[1].message).toContain('Stopped after 2 seconds');
  });

  test('a run that ends well but leaves something running past the limit is a failure, and is cleaned up', () => {
    const { status, results } = repeat(
      'db',
      '2',
      `trap 'exit 0' TERM; sleep 47 & echo $! >> "${dir}/pids"; wait`,
    );
    expect(status).toBe(1);
    expect(results.failed).toEqual([expect.objectContaining({ count: 2 })]);
    for (const pid of fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n')) {
      // Gone, or dead and not yet collected by the system.
      const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' });
      expect(stdout.trim()).toMatch(/^(Z.*)?$/);
    }
  });

  // macOS has no setsid.
  const withSetsid = spawnSync('which', ['setsid']).status === 0 ? test : test.skip;
  withSetsid(
    'a stopped script takes the run it is on with it, also after a run that left its output open',
    async () => {
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, 'bash'),
        `#!/bin/sh\nif [ -e "${dir}/second" ]; then echo $$ > "${dir}/pid"; exec sleep 40; fi\n` +
          `touch "${dir}/second"; setsid sleep 8 & exit 0\n`,
        { mode: 0o755 },
      );
      const script = spawn(
        process.execPath,
        [path.join(root, 'tools/repeat/repeat.mjs'), 'db', '2', path.join(dir, 'out')],
        { stdio: 'ignore', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
      );
      const closed = new Promise((resolve) => script.on('close', resolve));
      while (!fs.existsSync(path.join(dir, 'pid'))) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 300));
      script.kill('SIGTERM');
      expect(await closed).toBe(1);
      await new Promise((r) => setTimeout(r, 200));
      const pid = fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim();
      const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' });
      expect(stdout.trim()).toMatch(/^(Z.*)?$/);
    },
  );

  test('half a Jest report is a failure, and the next run still happens', () => {
    const half = 'for a in "$@"; do last="$a"; done; echo "{\\"testRes" > "$last"; exit 0';
    const { status, results } = repeat('jest', '2', half);
    expect(status).toBe(1);
    expect(results.failed).toEqual([
      { test: 'the run itself, outside any test', count: 2, message: 'Jest left no whole report.' },
    ]);
  });

  test('a Jest run that leaves no report is a failure even when it says it passed', () => {
    const { status } = repeat('jest', '2', 'exit 0');
    expect(status).toBe(1);
  });

  test.each([['1'], ['0'], ['ten'], ['']])('refuses to run %p times', (times) => {
    expect(repeat('jest', times, 'exit 0').status).toBe(2);
  });
});

describe('the issue', () => {
  test('puts what fails only sometimes first, and says when a suite left no results', () => {
    const text = lib.reportText(
      [
        {
          suite: 'jest',
          times: 10,
          failed: [
            { test: 'a: always', count: 10, message: 'x' },
            { test: 'b: `sometimes`\n# Title', count: 2, message: 'a ``` fence\n\n\nline' },
          ],
        },
      ],
      'https://example.test/run/1',
    );
    expect(text.indexOf('Fails only sometimes')).toBeLessThan(text.indexOf('Fails every time'));
    expect(text).toContain('(2 of 10 runs)');
    expect(text).toContain('  ````\n  a ``` fence\n  line\n  ````');
    expect(text).not.toMatch(/^# Title/m);
    expect(text).toContain('No results from: db');
    expect(text).toContain('https://example.test/run/1');
  });
});

test('a night with hundreds of failures still fits in an issue', () => {
  const failed = Array.from({ length: 300 }, (_, i) => ({
    test: `t${i}`,
    count: (i % 2) + 1,
    message: `${'x'.repeat(900)}\n`.repeat(9),
  }));
  const text = lib.reportText([{ suite: 'jest', times: 2, failed }], 'https://example.test/run');
  expect(text.length).toBeLessThan(65_536);
  expect(text).toContain('And 130 more');
});

test('only the job that runs no test code may write an issue', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/repeat.yml'), 'utf8');
  const [, report] = workflow.split(/^ {2}report:$/m);
  expect(workflow.match(/issues: write/g)).toHaveLength(1);
  expect(report).toContain('issues: write');
  expect(report).not.toMatch(/npm |npx /);
  expect(report).toContain("github.event_name == 'schedule'");
  // A job that runs out of time is cancelled, and failure() is false for it.
  expect(report).toContain('always()');
  expect(report).toContain("needs.repeat.result != 'success'");
});

test('a slow test is not stopped at 5 s, in any project', () => {
  const setup = fs.readFileSync(path.join(root, 'tools/jest/setup.js'), 'utf8');
  expect(
    Number(/^jest\.setTimeout\(([\d_]+)\);$/m.exec(setup)[1].replace(/_/g, '')),
  ).toBeGreaterThan(20_000);
});
