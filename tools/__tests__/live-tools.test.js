// Whatever a hosted job runs waits for the owner: the scripts, what they import, and the package
// that talks to the database (`liveTools` in .agents/scripts/lib/owner-review.mjs).
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const lib = (name) => JSON.stringify(path.join(root, '.agents/scripts/lib', name));

/** The kinds for these files; or, without any, for what the repo in `cwd` changed since `main`. */
function kinds(files, cwd = root) {
  const code = `import { ownerKinds } from ${lib('owner-review.mjs')};
    import { changedLines } from ${lib('stack.mjs')};
    const files = ${JSON.stringify(files ?? null)} ?? changedLines('main');
    process.stdout.write(JSON.stringify(ownerKinds({ files }).map((k) => k.kind)));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}
const LIVE = 'tools that touch live';

/** Every script of ours that these reach: imported, or named in them; and the packages they load. */
function reach(entries) {
  const files = new Set();
  const packages = new Set();
  const visit = (file) => {
    if (files.has(file)) return;
    files.add(file);
    if (/\.(sql|sh)$/.test(file)) return;
    expect(file).toMatch(/\.mjs$/); // Anything else needs a reader here first.
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    for (const [, from] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'([^']+)'/g)) {
      if (from.startsWith('.')) visit(path.posix.join(path.posix.dirname(file), from));
      else if (!from.startsWith('node:')) packages.add(from);
    }
    for (const [, named] of text.matchAll(/'((?:scripts|tools)\/[\w./-]+\.(?:mjs|js|sql|sh))'/g)) {
      visit(named);
    }
  };
  entries.forEach(visit);
  return { files: [...files], packages: [...packages] };
}

test('every script that a hosted job reaches', () => {
  const runner = 'tools/hosted/run.mjs';
  // The runner names the database scripts without their folder.
  const started = [...fs.readFileSync(path.join(root, runner), 'utf8').matchAll(/'([\w-]+\.mjs)'/g)]
    .map(([, name]) => `scripts/db/${name}`)
    .filter((file) => fs.existsSync(path.join(root, file)));
  expect(started).toEqual(
    expect.arrayContaining(['scripts/db/migrate.mjs', 'scripts/db/import-library.mjs']),
  );
  const { files, packages } = reach([runner, ...started]);
  expect(files).toEqual(
    expect.arrayContaining([
      'tools/db/pg-lib.mjs',
      'tools/db/library-lib.mjs',
      'scripts/db/verify.sql',
    ]),
  );
  // Sentry's setup is monitoring. Only its own job loads it, below, and that one never runs on live.
  const ours = files.filter((file) => !file.startsWith('tools/sentry/'));
  expect(files).not.toEqual(ours);
  expect(ours.filter((file) => !kinds([{ path: file }]).includes(LIVE))).toEqual([]);
  // One more package here needs its own line in `databaseDriver` (stack.mjs).
  expect(packages).toEqual(['pg']);
});

test("Sentry's setup waits for nobody, because it can't reach a project", () => {
  expect(kinds([{ path: 'tools/sentry/definition.mjs' }])).toEqual([]);
  expect(kinds([{ path: 'tools/sentry/sync.mjs' }])).toEqual([]);
  const run = fs.readFileSync(path.join(root, 'tools/hosted/run.mjs'), 'utf8');
  const branch = run.indexOf("} else if (job === 'sentry-check' || job === 'sentry') {");
  const uses = [...run.matchAll(/^.*sentry\/.*$/gm)].filter(([line]) => !/^\s*\/\//.test(line));
  expect(branch).toBeGreaterThan(0);
  expect(uses).toHaveLength(2);
  for (const use of uses) expect(use.index).toBeGreaterThan(branch);
  // Its jobs run on dev alone, and get Sentry's key and no other.
  const hosted = path.join(root, 'tools/hosted/hosted-lib.mjs');
  const code = `import { JOBS, jobProblems } from ${JSON.stringify(hosted)};
    const jobs = ['sentry', 'sentry-check'];
    const all = Object.fromEntries(Object.values(JOBS).flat().map((name) => [name, 'x']));
    process.stdout.write(JSON.stringify(jobs.map((job) => [JOBS[job], jobProblems(job, 'live', all).length])));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  expect(JSON.parse(res.stdout)).toEqual([
    [['SENTRY_SETUP_TOKEN'], 1],
    [['SENTRY_SETUP_TOKEN'], 1],
  ]);
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/hosted.yml'), 'utf8');
  const given = workflow.split('\n').filter((line) => /\bsecrets\b/.test(line.replace(/#.*/, '')));
  expect(given.length).toBeGreaterThan(1);
  for (const line of given) {
    const [, jobs, secret] =
      /^ +\w+: \$\{\{ contains\(fromJSON\('(\[[^']*\])'\), inputs\.job\) && secrets\.(\w+) \|\| '' \}\}$/.exec(
        line,
      ) ?? [];
    expect([line, /sentry/.test(jobs ?? 'sentry')]).toEqual([
      line,
      secret === 'SENTRY_SETUP_TOKEN',
    ]);
  }
  // Nothing else in the repo loads it.
  const load = /(import|require|from)\b[^;]{0,200}sentry\/(sync|definition)/;
  const tracked = spawnSync(
    'git',
    ['ls-files', '*.mjs', '*.js', '*.ts', '*.tsx', '*.json', '*.sh', '*.yml'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  ).stdout.trim();
  const loaders = tracked
    .split('\n')
    .filter(
      (file) => !/^tools\/(sentry|__tests__)\//.test(file) && fs.existsSync(path.join(root, file)),
    )
    .filter((file) => load.test(fs.readFileSync(path.join(root, file), 'utf8')));
  expect(loaders).toEqual(['tools/hosted/run.mjs']);
});

describe('a workflow that only watches or tries things out', () => {
  const MERGE = 'the merge rules';
  const file = (name) => `.github/workflows/${name}.yml`;
  const now = (name) => fs.readFileSync(path.join(root, file(name)), 'utf8');
  const change = (name, workflow) => kinds([{ path: file(name), existed: true, workflow }]);
  const SMALL = ['random-failures', 'smoke', 'local-stack'];

  test('the three that there are wait for nobody, nor does taking one out', () => {
    for (const name of SMALL) {
      expect([name, change(name, now(name))]).toEqual([name, []]);
      expect(change(name, null)).toEqual([]);
    }
  });

  test('every other workflow still waits, a new one too', () => {
    const others = fs
      .readdirSync(path.join(root, '.github/workflows'))
      .map((name) => name.replace(/\.yml$/, ''))
      .filter((name) => !SMALL.includes(name));
    expect(others).toEqual(expect.arrayContaining(['ci', 'hosted', 'owner-review', 'pr-gates']));
    for (const name of [...others, 'new', 'smoke-2']) {
      expect([name, change(name, now('smoke'))]).toEqual([name, expect.arrayContaining([MERGE])]);
    }
    expect(kinds([{ path: '.github/workflows/smoke.yaml', workflow: now('smoke') }])).toEqual([
      MERGE,
    ]);
    expect(kinds([{ path: file('smoke'), from: file('ci'), workflow: now('smoke') }])).toEqual([
      MERGE,
    ]);
    expect(kinds([{ path: file('new'), from: file('smoke'), workflow: now('smoke') }])).toEqual([
      MERGE,
    ]);
  });

  test('one of the three waits as soon as it could do more, or nobody read it', () => {
    const smoke = now('smoke');
    const more = (from, to) => {
      expect(smoke).toContain(from);
      return smoke.replace(from, to);
    };
    for (const text of [
      undefined,
      '',
      more('issues: write', 'contents: write'),
      more('issues: write', 'actions:  write'),
      more('issues: write', "id-token: 'write'"),
      more('permissions:\n', 'permissions: write-all\n'),
      more(/^permissions:\n {2}contents: read\n/m.exec(smoke)[0], ''),
      more('github.token', 'secrets.EXPO_TOKEN'),
      more('github.token', "secrets['EXPO_TOKEN']"),
      more('github.token', 'toJSON(secrets)'),
      more('github.token', 'secrets.SENTRY_DSN_2'),
      more('  pull_request:\n', '  pull_request_target:\n'),
      more('  pull_request:\n', '  workflow_run:\n'),
      more('  smoke:\n', '  smoke:\n    environment: live\n'),
      more('  smoke:\n', '  smoke:\n    "environment" : live\n'),
      more('  smoke:\n', '  smoke:\n    runs-on: self-hosted\n'),
      `${smoke}          # \${{ secrets.EXPO_TOKEN }}\n`,
      more('${{ github.token }}', '"${{ \\x73ecrets.EXPO_TOKEN }}"'),
      more('${{ github.token }}', '"${{ \\u0073ecrets.EXPO_TOKEN }}"'),
      more('${{ github.token }}', '"${{ sec\\\n            rets.EXPO_TOKEN }}"'),
      // A job with a required check's name, or one that runs elsewhere.
      ...['lint', 'db', 'pr-gates', 'local-stack', 'look'].map(
        (name) =>
          `${smoke}  ${name}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n`,
      ),
      more('  smoke:\n', '  smoke:\n    name: lint\n'),
      more('  smoke:\n', '  smoke:\n    uses: someone/else/.github/workflows/a.yml@main\n'),
      more('    runs-on: ubuntu-latest\n', '    runs-on: fedora\n'),
      more('    runs-on: ubuntu-latest\n', '    strategy:\n      matrix:\n        os: [a]\n'),
      // A queue that it shares with a hosted job.
      more('group: smoke-${{ github.ref }}', 'group: hosted-live'),
      more('group: smoke-${{ github.ref }}', 'group: local-stack-${{ github.ref }}'),
      more('  smoke:\n', '  smoke:\n    concurrency: hosted-live\n'),
      more(/^concurrency:\n.*\n.*\n/m.exec(smoke)[0], 'concurrency: { group: hosted-live }\n'),
      more('  pull_request:\n', '  push:\n'),
      smoke.replace(/^on:\n[^]*?(?=^permissions:)/m, 'on:\n    issue_comment:\n'),
      smoke.replace(/^on:\n[^]*?(?=^permissions:)/m, 'on:\n    [push, issue_comment]\n'),
      more('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n      big\n'),
      ...['t', 'n', '_'].map((c) =>
        more('${{ github.token }}', `"\${{\\${c}secrets.EXPO_TOKEN }}"`),
      ),
      more('jobs:\n', 'defaults:\n  run:\n    shell: bash\njobs:\n'),
    ]) {
      expect([text?.length, change('smoke', text)]).toEqual([text?.length, [MERGE]]);
    }
  });
});

test('other tools of the repo wait for nobody', () => {
  for (const file of [
    'tools/local/stack.mjs',
    'tools/db/run-tap.mjs',
    'tools/smoke/report.js',
    'data/library/nouzot.json',
  ]) {
    expect(kinds([{ path: file }])).toEqual([]);
  }
});

test('a folder of packages, or a second lock file, in the repo', () => {
  expect(kinds([{ path: 'scripts/node_modules/pg/index.js' }])).toEqual([LIVE]);
  expect(kinds([{ path: 'npm-shrinkwrap.json' }])).toEqual([LIVE]);
});

test("what decides which package or which database a job's script or a build gets", () => {
  for (const file of [
    'scripts/db/package.json',
    'tools/package.json',
    'supabase/functions/deno.json',
    'supabase/functions/ping/deno.jsonc',
    'apps/mobile/.eas/workflows/build.yml',
    'apps/mobile/app.config.ts',
    '.env.dev',
    'apps/mobile/.env',
  ]) {
    expect([file, kinds([{ path: file }])]).toEqual([file, [LIVE]]);
  }
  expect(kinds([{ path: '.env.example' }])).toEqual([]);
});

test('a way to sign in switched on or off', () => {
  const migration = (text) => kinds([{ path: 'supabase/migrations/0200_x.sql', text }]);
  for (const sql of [
    "update identity.sign_in_methods set enabled = false where id = 'google';",
    "insert into identity.sign_in_methods (id, sort) values ('x', 4);",
    'delete from only identity.sign_in_methods;',
    'alter table identity.sign_in_methods alter column enabled set default false;',
    'set search_path = identity; update sign_in_methods set enabled = true;',
    "execute format('update %I.%I', 'identity', 'sign_in_methods');",
  ]) {
    expect(migration(sql)).toEqual(['sign-in and erasing accounts']);
  }
});

describe('package-lock.json and package.json', () => {
  let dir;
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const lock = (change = () => {}) => {
    const packages = {
      '': { dependencies: { react: '1' }, devDependencies: { pg: '8' } },
      'node_modules/pg': { version: '8.0.0', integrity: 'a', dependencies: { 'pg-types': '2' } },
      'node_modules/pg-types': { version: '2.0.0', integrity: 'b' },
      'node_modules/react': { version: '1.0.0', integrity: 'c' },
    };
    change(packages);
    return JSON.stringify({ lockfileVersion: 3, packages });
  };
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'x');
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-tools-'));
    git('init', '-q', '-b', 'main');
    commit({ 'package-lock.json': lock(), 'package.json': '{"scripts":{}}' });
    git('checkout', '-qb', 'work');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test.each([
    ['another version', (p) => (p['node_modules/pg'].version = '8.0.1')],
    ['another file for the same version', (p) => (p['node_modules/pg-types'].integrity = 'z')],
    ['another source', (p) => (p['node_modules/pg'].resolved = 'https://example.test/pg.tgz')],
    [
      'one more package under it',
      (p) => {
        p['node_modules/pg-types'].dependencies = { x: '1' };
        p['node_modules/x'] = { version: '1.0.0' };
      },
    ],
    [
      'a copy of its own of something it needs',
      (p) => (p['node_modules/pg/node_modules/pg-types'] = { version: '2.0.1' }),
    ],
    [
      'a second path to the same place',
      (p) => (p['node_modules/x/../pg'] = { version: '8.0.0', integrity: 'evil' }),
    ],
    [
      'the same place with a slash behind it',
      (p) => (p['node_modules/pg/'] = { version: '8.0.0', integrity: 'evil' }),
    ],
    [
      'a link to a folder inside it',
      (p) => {
        p['node_modules/x'] = { resolved: 'node_modules/pg/lib', link: true };
        p['node_modules/pg/lib'] = { dependencies: { 'pg-types': '2' } };
      },
    ],
    [
      'a linked folder with a copy of its own',
      (p) => {
        p['node_modules/x'] = { resolved: 'scripts', link: true };
        p['scripts/node_modules/pg'] = { version: '9.0.0' };
      },
    ],
    ['a link in its place', (p) => (p['node_modules/pg'] = { resolved: 'tools/pg', link: true })],
  ])('the database package: %s', (_, change) => {
    commit({ 'package-lock.json': lock(change) });
    expect(kinds(null, dir)).toEqual([LIVE]);
  });

  test('a lock file that nobody can read', () => {
    commit({ 'package-lock.json': '{' });
    expect(kinds(null, dir)).toEqual([LIVE]);
  });

  test('our own packages in the lock file are the usual way', () => {
    const ours = (p) => {
      p['node_modules/@kv/ui'] = { resolved: 'packages/ui', link: true };
      p['packages/ui'] = { version: '0.0.0' };
      p['packages/ui/node_modules/react'] = { version: '2.0.0' };
      p['node_modules/@x/y/node_modules/@z/w'] = { version: '1.0.0' };
    };
    commit({ 'package-lock.json': lock(ours) });
    expect(kinds(null, dir)).toEqual([]);
  });

  test('any other package waits for nobody', () => {
    commit({ 'package-lock.json': lock((p) => (p['node_modules/react'].version = '1.0.1')) });
    expect(kinds(null, dir)).toEqual([]);
  });

  test.each([
    ['what Expo runs before a build', '{"scripts":{"eas-build-pre-install":"true"}}'],
    ['what Expo runs after a build', '{"scripts":{"eas-build-on-success":"true"}}'],
    ['which database a build uses', '{"scripts":{"build:dev":"x live"}}'],
    ['a name that answers for a package', '{"name":"pg","exports":"./x.mjs","scripts":{}}'],
  ])('%s', (_, text) => {
    commit({ 'package.json': text });
    expect(kinds(null, dir)).toEqual(['the merge rules']);
  });

  test.each(['supabase/migrations/0200_x.sql', 'packages/x', '.eas'])(
    'a file that is only a link to another: %s',
    (file) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.symlinkSync('../../notes.txt', path.join(dir, file));
      commit({ 'notes.txt': 'drop policy a on b;' });
      expect(kinds(null, dir)).toEqual([LIVE]);
    },
  );
});
