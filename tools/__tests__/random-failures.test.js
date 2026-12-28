// tools/ci/random-failures.mjs: a job that failed and passed on the same code, named by what
// failed in it. The log lines here are shortened from real runs of December 2026.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const file = path.join(root, 'tools/ci/random-failures.mjs');

/** Runs an async body with the module as `m` and the arguments as `a`. */
function run(body, ...args) {
  const code = `import * as m from ${JSON.stringify(file)};
    const a = ${JSON.stringify(args)};
    const out = await (async () => { ${body} })();
    process.stdout.write(JSON.stringify(out));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const at = (line) => `2026-12-22T22:57:11.1323479Z ${line}\n`;
const log = (...lines) => lines.map(at).join('');

describe('what failed in a job', () => {
  const what = (lines, steps = [{ name: 'Set up', conclusion: 'success' }]) =>
    run('return m.whatFailed({ steps: a[1] }, a[0])', log(...lines), steps);
  const steps = [
    { name: 'Set up', conclusion: 'success' },
    { name: 'Run npm ci', conclusion: 'failure' },
  ];

  test('Jest tests, once each, with their file', () => {
    expect(
      what([
        '\u001b[31mFAIL\u001b[0m mobile apps/mobile/__tests__/pages.test.tsx',
        '  ● Console',
        '  ● Directory › says when nothing matches',
        'Summary of all failing tests',
        'FAIL apps/mobile/__tests__/pages.test.tsx',
        '  ● Directory › says when nothing matches',
      ]),
    ).toEqual(['apps/mobile/__tests__/pages.test.tsx: Directory › says when nothing matches']);
  });

  test('a file that never started', () => {
    expect(what(['FAIL tools tools/__tests__/a.test.js', '  ● Test suite failed to run'])).toEqual([
      "tools/__tests__/a.test.js: doesn't start",
    ]);
  });

  test('a pgTAP file', () => {
    expect(what(['FAIL supabase/tests/116_feedback.test.sql', '  - ERROR:  duplicate'])).toEqual([
      'supabase/tests/116_feedback.test.sql',
    ]);
  });

  test('the first device flow, not the ones that fell with it', () => {
    expect(
      what([
        '[Passed] gate (3s)',
        '[Failed] group-join-and-post (1m 12s)',
        '[Failed] feedback (70ms)',
      ]),
    ).toEqual(['device flow: group-join-and-post']);
  });

  test('many tests at once are one problem', () => {
    const tests = Array.from({ length: 6 }, (_, i) => `  ● Suite › test ${i}`);
    expect(what(['FAIL a.test.js', ...tests])).toEqual(['over 5 tests at once']);
  });

  test('the step when no test failed, and nothing for a job that never started', () => {
    expect(what(['npm error network'], steps)).toEqual(['step: Run npm ci']);
    expect(what([], steps)).toEqual(['step: Run npm ci']);
    expect(what([])).toEqual(['the job itself']);
    expect(what([], [])).toEqual([]);
  });

  test('a test outside every describe, and a Deno test', () => {
    expect(what(['FAIL tools a.test.js', '  ● the workflow only reads'])).toEqual([
      'a.test.js: the workflow only reads',
    ]);
    expect(what(['a DSN gives the host => ./_shared/sentry_test.ts:7:6', 'error: x'])).toEqual([
      '_shared/sentry_test.ts: a DSN gives the host',
    ]);
  });

  test("an action's version isn't part of the name", () => {
    const step = { name: `Run actions/checkout@${'3'.repeat(40)}`, conclusion: 'failure' };
    expect(what([], [step])).toEqual(['step: Run actions/checkout']);
  });

  test('nothing when the migration check said why', () => {
    const { problems } = run(
      `const { numberProblems } = await import(${JSON.stringify(path.join(root, 'tools/db/check-migrations.mjs'))});
       return { problems: numberProblems(['0002_b.sql'], ['0001_a.sql', '0002_b.sql']) };`,
    );
    expect(problems).toHaveLength(1);
    expect(what(problems, steps)).toEqual([]);
  });
});

const TREE = 'same-tree';
const SINCE = Date.parse('2026-12-20T00:00:00Z');
const job = (id, runId, conclusion, day, name = 'test') => ({
  id,
  run: runId,
  name,
  conclusion,
  completed_at: `2026-12-${day}T10:00:00Z`,
  steps: [{ name: 'Set up', conclusion: 'success' }],
  html_url: `https://example.test/${id}`,
});

describe('jobs that failed and passed on the same code', () => {
  const mixed = (...runs) =>
    run(
      'return m.mixedJobs(a[0], a[1]).map(({ failed, passed }) => [failed.id, passed.id])',
      runs.map(([tree, ...jobs]) => ({ run: jobs[0].run, tree, workflow: 'ci.yml', jobs })),
      { since: SINCE, until: Date.parse('2026-12-24T00:00:00Z') },
    );

  test('a pull request that passed, then main that failed', () => {
    expect(mixed([TREE, job(1, 10, 'success', 21)], [TREE, job(2, 11, 'failure', 22)])).toEqual([
      [2, 1],
    ]);
  });

  test('an old failure counts on the day it passes', () => {
    expect(mixed([TREE, job(1, 10, 'failure', 19)], [TREE, job(2, 11, 'success', 21)])).toEqual([
      [1, 2],
    ]);
    expect(mixed([TREE, job(1, 10, 'failure', 18)], [TREE, job(2, 11, 'success', 19)])).toEqual([]);
  });

  test('what counts is when the whole run ended, since a run is listed only then', () => {
    const early = [TREE, job(1, 10, 'failure', 19), job(3, 10, 'success', 21, 'build')];
    expect(mixed(early, [TREE, job(2, 11, 'success', 19)])).toEqual([[1, 2]]);
    // Still going when this look began: the next one takes it.
    const late = [TREE, job(1, 10, 'failure', 21), job(3, 10, 'success', 25, 'build')];
    expect(mixed(late, [TREE, job(2, 11, 'success', 21)])).toEqual([]);
  });

  test('a job that GitHub copies into the next attempt counts once', () => {
    expect(
      mixed(
        [TREE, job(1, 10, 'failure', 21)],
        [TREE, job(5, 10, 'failure', 21)],
        [TREE, job(2, 10, 'success', 22)],
      ),
    ).toEqual([[1, 2]]);
  });

  test("a quiet night's green device test is no pass", () => {
    const flows = (conclusion) => [{ name: 'Run the device flows', conclusion }];
    const night = (conclusion) =>
      run(
        'return m.mixedJobs(a[0], a[1]).length',
        [
          { run: 1, tree: TREE, workflow: 'smoke.yml', jobs: [job(1, 1, 'failure', 21, 'smoke')] },
          {
            run: 2,
            tree: TREE,
            workflow: 'smoke.yml',
            jobs: [{ ...job(2, 2, 'success', 22, 'smoke'), steps: flows(conclusion) }],
          },
        ],
        { since: SINCE, until: Date.parse('2026-12-24T00:00:00Z') },
      );
    expect(night('skipped')).toBe(0);
    expect(night('success')).toBe(1);
    // The name is the one in the workflow.
    const smoke = fs.readFileSync(path.join(root, '.github/workflows/smoke.yml'), 'utf8');
    expect(smoke).toContain('- name: Run the device flows\n');
  });

  test('other code, another job, a stopped run or two failures are nothing', () => {
    expect(mixed([TREE, job(1, 10, 'success', 21)], ['other', job(2, 11, 'failure', 22)])).toEqual(
      [],
    );
    expect(
      mixed([TREE, job(1, 10, 'success', 21, 'lint')], [TREE, job(2, 11, 'failure', 22)]),
    ).toEqual([]);
    expect(mixed([TREE, job(1, 10, 'success', 21)], [TREE, job(2, 11, 'cancelled', 22)])).toEqual(
      [],
    );
    expect(mixed([TREE, job(1, 10, 'failure', 21)], [TREE, job(2, 11, 'timed_out', 22)])).toEqual(
      [],
    );
  });

  test('the secrets job reads the history too, so only the same run started again counts', () => {
    const fail = [TREE, job(1, 10, 'failure', 21, 'secrets')];
    expect(mixed(fail, [TREE, job(2, 11, 'success', 22, 'secrets')])).toEqual([]);
    expect(mixed(fail, [TREE, job(2, 10, 'success', 22, 'secrets')])).toEqual([[1, 2]]);
  });
});

describe('from GitHub', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const merge = (sha) => log('[command]/usr/bin/git log -1 --format=%H', sha);
  const failing = ['FAIL a.test.js', '  ● A › b'];

  /** `trees`: the tree of each commit that a log names. */
  const find = ({ runs, jobs, logs, trees = {} }) =>
    run(
      `const [runs, jobs, logs, trees, since] = a;
       const api = async (p) => {
         const attempt = /runs\\/(\\d+)\\/attempts\\/(\\d+)/.exec(p);
         if (attempt) return { jobs: jobs[attempt[1] + '/' + attempt[2]] ?? [] };
         const commit = /git\\/commits\\/(\\w+)/.exec(p)?.[1];
         if (commit) { if (trees[commit]) return { tree: { sha: trees[commit] } }; throw new Error('gh: Not Found (HTTP 404)'); }
         return { workflow_runs: p.includes('/ci.yml/') ? runs : [] };
       };
       const log = async (id) => { if (logs[id] === undefined) throw new Error('gh: Gone (HTTP 410)'); if (logs[id] === 503) throw new Error('gh: HTTP 503'); return logs[id]; };
       return (await m.find({ api, log, since })).map((one) => [one.failed.id, one.name]);`,
      runs,
      jobs,
      logs,
      trees,
      SINCE,
    );
  const listed = (id, conclusion, attempts = 1) => ({
    id,
    conclusion,
    run_attempt: attempts,
    updated_at: '2026-12-22T10:01:00Z',
  });
  const twoRuns = {
    runs: [
      { ...listed(10, 'success'), head_commit: { tree_id: TREE } },
      { ...listed(11, 'failure'), head_commit: { tree_id: TREE } },
    ],
    jobs: { '10/1': [job(1, 10, 'success', 21)], '11/1': [job(2, 11, 'failure', 22)] },
    logs: { 1: merge(A), 2: merge(B) + log(...failing) },
  };

  test('two runs count when both really tested the same files', () => {
    expect(find({ ...twoRuns, trees: { [A]: 't1', [B]: 't1' } })).toEqual([
      [2, 'a.test.js: A › b'],
    ]);
  });

  test("and don't when main had moved in between, or GitHub can't say", () => {
    expect(find({ ...twoRuns, trees: { [A]: 't1', [B]: 't2' } })).toEqual([]);
    expect(find(twoRuns)).toEqual([]);
    expect(find({ ...twoRuns, logs: { 2: twoRuns.logs[2] }, trees: { [B]: 't1' } })).toEqual([]);
  });

  test('a run started again needs no such proof', () => {
    const again = {
      runs: [{ ...listed(10, 'success', 2), head_commit: null }],
      jobs: { '10/1': [job(1, 10, 'failure', 21)], '10/2': [job(2, 10, 'success', 21)] },
    };
    expect(find({ ...again, logs: { 1: log(...failing) } })).toEqual([[1, 'a.test.js: A › b']]);
    expect(find({ ...again, logs: {} })).toEqual([[1, 'the job itself']]);
  });

  test('an error that is not "gone" stops the look, so the next one starts there again', () => {
    expect(() => find({ ...twoRuns, logs: { 1: 503, 2: '' } })).toThrow('HTTP 503');
  });

  test('reads no jobs where every run passed, or where nothing is new', () => {
    const jobs = null; // Reading one would throw.
    const green = twoRuns.runs.map((one) => ({ ...one, conclusion: 'success' }));
    expect(find({ ...twoRuns, runs: green, jobs })).toEqual([]);
    const old = twoRuns.runs.map((one) => ({ ...one, updated_at: '2026-12-19T10:00:00Z' }));
    expect(find({ ...twoRuns, runs: old, jobs })).toEqual([]);
  });
});

describe('to Sentry', () => {
  const failure = {
    name: 'a.test.js: A › b',
    failed: { ...job(2, 11, 'failure', 22), workflow: 'ci.yml' },
    passed: job(1, 10, 'success', 21),
  };

  test('one problem for each test, and the same event for the same failure', () => {
    const [one, same, next] = run(
      `return [a[0], { ...a[0], failed: { ...a[0].failed, id: 3 } }, { ...a[0], failed: { ...a[0].failed, run: 12 } }].map((f) =>
         m.sentryEnvelope(f).split('\\n').map((line) => JSON.parse(line)));`,
      failure,
    );
    expect(one[1]).toEqual({ type: 'event' });
    expect(one[2]).toMatchObject({
      environment: 'ci',
      level: 'warning',
      timestamp: '2026-12-22T10:00:00Z',
      message: { formatted: 'Fails at random: a.test.js: A › b' },
      extra: { failed: 'https://example.test/2', passed: 'https://example.test/1' },
    });
    expect(one[2].event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(same).toEqual(one);
    expect(next[2].event_id).not.toBe(one[2].event_id);
    expect(next[2].fingerprint).toEqual(one[2].fingerprint);
  });

  test('to the address in the DSN, and a refusal stops the job without showing the key', () => {
    const [sent, refused, wrong] = run(
      `const calls = [];
       const post = (ok) => async (url, init) => (calls.push([url, init.body]), { ok, status: 429 });
       await m.send(a[0], 'body', post(true));
       const say = (p) => p.then(() => 'sent', (e) => e.message);
       return [calls[0], await say(m.send(a[0], 'body', post(false))), await say(m.send('nope', '', post(true)))];`,
      'https://abc123@o1.ingest.example.test/42',
    );
    expect(sent).toEqual(['https://o1.ingest.example.test/api/42/envelope/', 'body']);
    expect(refused).toBe('Sentry answered 429.');
    expect(wrong).toBe('SENTRY_DSN is not a Sentry address.');
  });

  test("the summary, with a name that can't add markup", () => {
    const [text, none] = run(
      'return [m.summary([a[0]], a[1]), m.summary([], a[1])]',
      {
        ...failure,
        name: 'x | <img src=y> `[a](b)`',
      },
      SINCE,
    );
    expect(text).toContain(
      '| `x   <img src=y>  [a](b) ` | `test` | [2026-12-22](https://example.test/2) |',
    );
    expect(none).toBe('Nothing failed at random since 2026-12-20 00:00 UTC.\n');
  });
});

test('the workflow only reads GitHub, and only from main', () => {
  const text = fs.readFileSync(path.join(root, '.github/workflows/random-failures.yml'), 'utf8');
  expect(text).toMatch(/^permissions:\n {2}actions: read\n {2}contents: read\n\n/m);
  expect(text).toContain("if: github.ref == 'refs/heads/main'");
  expect(text).not.toMatch(/npm (ci|install)|npx/);
});
