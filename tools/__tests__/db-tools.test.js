const { execFile, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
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
const migrations = (nameStatus, renames) =>
  call('check-migrations.mjs', 'migrationProblems', nameStatus, renames);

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

  it('lists skip reasons and still counts skips as run', () => {
    const r = tap('1..2\nok 1 - a\nok 2 # SKIP no storage here\n');
    expect(r).toMatchObject({ ok: true, ran: 2, skips: ['no storage here'] });
    expect(tap('1..1\nok 1 - a\n').skips).toEqual([]);
  });

  it('lists a skip_all plan as a skip', () => {
    expect(tap('1..0 # Skip no vault here\n')).toMatchObject({
      ok: true,
      planned: 0,
      skips: ['no vault here'],
    });
  });
});

describe('run-tap.mjs', () => {
  // A fake psql on PATH prints the TAP held in $FAKE_TAP, so no database is needed.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-psql-'));
  fs.writeFileSync(path.join(bin, 'psql'), '#!/bin/sh\nprintf "%s\\n" "$FAKE_TAP"\n', {
    mode: 0o755,
  });
  afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

  const run = (file, tapText, env = {}) =>
    spawnSync(process.execPath, [path.join(root, 'tools/db/run-tap.mjs'), 'url', file], {
      encoding: 'utf8',
      env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}`, FAKE_TAP: tapText },
    });
  const skipped = '1..2\nok 1 - a\nok 2 # SKIP no Storage tables';

  it('prints the skip count and fails on an unexpected skip', () => {
    const r = run('supabase/tests/031_media.test.sql', skipped);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('(2 tests, 1 skipped)');
    expect(r.stderr).toContain('031_media.test.sql: no Storage tables');
  });

  it('passes when KV_ALLOW_TAP_SKIP=1', () => {
    expect(
      run('supabase/tests/031_media.test.sql', skipped, { KV_ALLOW_TAP_SKIP: '1' }).status,
    ).toBe(0);
  });

  it('passes a listed skip, but only with its exact reason', () => {
    const reason = 'this database has no auth.sessions table';
    const file = 'supabase/tests/095_account_deletion.test.sql';
    expect(run(file, `1..1\nok 1 # SKIP ${reason}`).status).toBe(0);
    expect(run(file, '1..1\nok 1 # SKIP something else').status).toBe(1);
    expect(run('supabase/tests/031_media.test.sql', `1..1\nok 1 # SKIP ${reason}`).status).toBe(1);
  });

  it('passes a file with no skips', () => {
    const r = run('supabase/tests/031_media.test.sql', '1..1\nok 1 - a');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('(1 tests)');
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

const lib = (fn, ...args) => call('migrate-lib.mjs', fn, ...args);
const REF = 'abcdefghijklmnopqrst';
const OTHER = 'zzzzzzzzzzzzzzzzzzzz';
const direct = (ref) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;
const pooler = (ref) =>
  `postgresql://postgres.${ref}:s3cret@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;

describe('migration runner helpers', () => {
  it('reads the project ref from direct and pooler URLs', () => {
    expect(lib('refFromUrl', direct(REF))).toBe(REF);
    expect(lib('refFromUrl', pooler(REF))).toBe(REF);
    expect(lib('refFromUrl', 'postgresql://postgres:x@example.com/postgres')).toBeNull();
  });

  it('refuses a URL for another project or env', () => {
    expect(lib('checkTarget', 'dev', REF, direct(REF))).toEqual([]);
    expect(lib('checkTarget', 'dev', REF, direct(OTHER))[0]).toMatch(/points at project/);
    expect(lib('checkTarget', 'staging', REF, direct(REF))[0]).toMatch(/Unknown env/);
    expect(lib('checkTarget', 'prod', undefined, direct(REF))[0]).toMatch(/SUPABASE_PROD_REF/);
  });

  it('allows --env local only on this machine', () => {
    expect(
      lib('checkTarget', 'local', undefined, 'postgresql://postgres@127.0.0.1:5432/x'),
    ).toEqual([]);
    expect(lib('checkTarget', 'local', undefined, 'postgresql://postgres@/x?host=/tmp')).toEqual(
      [],
    );
    expect(lib('checkTarget', 'local', undefined, direct(REF))).toHaveLength(1);
    for (const elsewhere of ['host=db.example.com', 'hostaddr=203.0.113.9', 'service=prod']) {
      const url = `postgresql://postgres@localhost/x?${elsewhere}`;
      expect(lib('checkTarget', 'local', undefined, url)).toHaveLength(1);
    }
  });

  it('names a password that was pasted with its brackets or not encoded', () => {
    const problem = (password) =>
      lib('checkTarget', 'dev', REF, `postgresql://postgres:${password}@db.${REF}.supabase.co/x`);
    expect(problem('[YOUR-PASSWORD]')[0]).toMatch(/square brackets/);
    expect(problem('[s3cret]')[0]).toMatch(/square brackets/);
    for (const raw of ['s3/cret', 's3?cret', 's3#cret', 's3%cret', 's3 cret']) {
      expect(problem(raw)[0]).toMatch(/must be encoded/);
      expect(problem(raw)[0]).not.toContain('cret');
    }
    for (const fine of ['s3%2Fcret', '%5Bs3cret%5D', 's3:cret', 's3@cret', 's[3]cret']) {
      expect(problem(fine)).toEqual([]);
    }
    const withQuery = `${direct(REF)}?application_name=me@host`;
    expect(lib('checkTarget', 'dev', REF, withQuery)).toEqual([]);
  });

  it('says what to try after a failed connection', () => {
    const hint = (err, url) => lib('connectHint', err, url);
    expect(hint({ code: 'ENETUNREACH' }, direct(REF))).toMatch(/Session pooler/);
    expect(hint({ code: '28P01' }, pooler(REF))).toMatch(/refused the password/);
    expect(hint({ message: 'Tenant or user not found' }, pooler(REF))).toMatch(
      /Copy the whole address/,
    );
    expect(
      hint({ message: `(ENOTFOUND) tenant/user postgres.${REF} not found` }, pooler(REF)),
    ).toMatch(/Copy the whole address/);
    expect(hint({ message: 'timeout expired' }, direct(REF))).toMatch(/Session pooler/);
    expect(hint({ code: 'ECONNREFUSED' }, 'postgresql://postgres@127.0.0.1:5432/x')).toBe('');
    expect(hint({ code: '28P01' }, direct(REF))).not.toContain('s3cret');
  });

  it('redacts passwords', () => {
    expect(lib('redact', `failed: ${direct(REF)}`)).not.toContain('s3cret');
    expect(lib('redact', pooler(REF))).toContain(`postgres.${REF}:***@`);
    expect(lib('redact', `at postgresql://postgres:s3@cret@db.${REF}.supabase.co/x now`)).toBe(
      `at postgresql://postgres:***@db.${REF}.supabase.co/x now`,
    );
  });

  it('plans pending migrations and flags a changed history', () => {
    const files = [
      { version: '0001', name: 'a', sql: 'select 1;' },
      { version: '0002', name: 'b', sql: 'select 2;' },
    ];
    const ok = lib('planMigrations', files, [{ version: '0001', sql: 'select 1;' }]);
    expect(ok.pending.map((f) => f.version)).toEqual(['0002']);
    expect(ok.problems).toEqual([]);
    const changed = lib('planMigrations', files, [{ version: '0001', sql: 'select 9;' }]);
    expect(changed.problems[0]).toMatch(/changed after it was applied/);
    const missing = lib('planMigrations', files.slice(1), [{ version: '0001', sql: 'x' }]);
    expect(missing.problems.join()).toMatch(/file is missing/);
  });

  it('stands in pg_cron and pg_net only through withStandins', () => {
    const sql = 'create extension if not exists pg_cron with schema pg_catalog;\nselect 1;';
    expect(lib('withStandins', sql)).toBe('create schema if not exists cron;\nselect 1;');
  });

  it('reads exposed schemas from the PostgREST error', () => {
    const inHint = (list) =>
      lib('exposedFromError', {
        code: 'PGRST106',
        message: 'Invalid schema: x',
        hint: `Only the following schemas are exposed: ${list}`,
      });
    expect(inHint('api')).toEqual(['api']);
    expect(inHint('api, public')).toEqual(['api', 'public']);
    // An unusual name must not be cut down to a list that passes.
    expect(inHint('api-private')).toEqual(['api-private']);
    expect(inHint('api, "Odd"')).toEqual(['api', '"Odd"']);
    expect(inHint('')).toBeNull();
    // Older PostgREST versions put the list in the message.
    const message = 'The schema must be one of the following: api, public';
    expect(lib('exposedFromError', { code: 'PGRST106', message, hint: null })).toEqual([
      'api',
      'public',
    ]);
    expect(lib('exposedFromError', { code: 'OTHER', message })).toBeNull();
  });

  it('passes verify only when the list is exactly api', () => {
    expect(lib('exposedIssue', { schemas: ['api'] })).toBeNull();
    expect(lib('exposedIssue', { schemas: ['api', 'public'] })).toBe(
      'exposed_schemas|api, public (expected only api)',
    );
    expect(lib('exposedIssue', { schemas: ['public'] })).toMatch(/expected only api/);
    expect(lib('exposedIssue', { error: 'HTTP 502' })).toBe(
      'exposed_schemas|could not read the list: HTTP 502',
    );
  });
});

describe('readExposedSchemas', () => {
  const KEY = 'sb_publishable_test';
  // Copied from a hosted project: the gateway keeps the root path for secret keys.
  const ROOT_REFUSED = {
    code: 'UNAUTHORIZED_INVALID_API_KEY_TYPE',
    message: 'Invalid API key type',
    hint: 'Only secret API keys can be used for this endpoint.',
  };
  let server;
  let url;
  let requests;
  let answer;

  beforeEach(async () => {
    requests = [];
    server = http.createServer((req, res) => {
      requests.push({ path: req.url, headers: req.headers });
      const [status, body] = /^\/rest\/v1\/?(\?|$)/.test(req.url) ? [401, ROOT_REFUSED] : answer;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(() => new Promise((done) => server.close(done)));

  // Not call(): spawnSync would block the server above.
  const read = (base, key = KEY) =>
    new Promise((resolve, reject) => {
      const code = `import { readExposedSchemas } from ${JSON.stringify(path.join(root, 'tools/db/migrate-lib.mjs'))};
        process.stdout.write(JSON.stringify(await readExposedSchemas(${JSON.stringify(base)}, ${JSON.stringify(key)})));`;
      execFile(process.execPath, ['--input-type=module', '-e', code], (err, stdout) =>
        err ? reject(err) : resolve(JSON.parse(stdout)),
      );
    });

  it('reads the list with a public key, without asking for the root path', async () => {
    answer = [
      406,
      {
        code: 'PGRST106',
        details: null,
        hint: 'Only the following schemas are exposed: api, public',
        message: 'Invalid schema: kv_no_such_schema',
      },
    ];
    expect(await read(`${url}/`)).toEqual({ schemas: ['api', 'public'] });
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/rest/v1/kv_no_such_relation');
    expect(requests[0].headers).toMatchObject({
      apikey: KEY,
      'accept-profile': 'kv_no_such_schema',
    });
  });

  it('gives the status and the error when the answer has no list', async () => {
    answer = [401, ROOT_REFUSED];
    expect(await read(url)).toEqual({
      error:
        'HTTP 401 UNAUTHORIZED_INVALID_API_KEY_TYPE: Invalid API key type. Only secret API keys can be used for this endpoint.',
    });
  });

  it('gives the status when the answer is not JSON', async () => {
    answer = [502, '<html>Bad gateway</html>'];
    expect(await read(url)).toEqual({ error: 'HTTP 502: <html>Bad gateway</html>' });
  });

  it('gives the reason when the request itself fails', async () => {
    const { error } = await read('http://127.0.0.1:1');
    expect(error).toMatch(/^the request failed: \S/);
  });

  it('never repeats the key or a password', async () => {
    answer = [401, { message: `Bad key ${KEY}` }];
    expect(await read(url)).toEqual({ error: 'HTTP 401: Bad key ***.' });
    expect((await read(url, 'sb_secret_ABC\nDEF')).error).toMatch(/^the publishable key has/);
    const { error } = await read('postgresql://postgres:s3@cret@db.example.co:5432/postgres');
    expect(error).toMatch(/^the project URL must look like/);
    expect((await read('not a url')).error).toMatch(/^the project URL must look like/);
    expect(requests).toHaveLength(1);
  });
});

describe('migrate.mjs', () => {
  const run = (args, env) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/db/migrate.mjs'), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
      input: '',
    });

  it('stops a prod apply without the confirmation, before connecting', () => {
    const res = run(['apply', '--env', 'prod'], {
      SUPABASE_PROD_REF: REF,
      SUPABASE_PROD_DB_URL: direct(REF),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/Stopped: prod needs the prod project ref/);
    expect(res.stdout + res.stderr).not.toContain('s3cret');
  });

  it('stops a prod apply with the wrong confirmation', () => {
    const res = run(['apply', '--env', 'prod', '--confirm', OTHER], {
      SUPABASE_PROD_REF: REF,
      SUPABASE_PROD_DB_URL: direct(REF),
    });
    expect(res.status).toBe(1);
  });

  it('refuses a dev URL that points at the prod project', () => {
    const res = run(['plan', '--env', 'dev'], {
      SUPABASE_DEV_REF: REF,
      SUPABASE_DEV_DB_URL: direct(OTHER),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/points at project/);
    expect(res.stderr).not.toContain('s3cret');
  });
});

describe('approved migration renames', () => {
  const line = 'R097\tsupabase/migrations/0067_a.sql\tsupabase/migrations/0068_a.sql';
  test('a listed rename passes; an unlisted one, or other changes to the file, fail', () => {
    const renames = [{ from: '0067_a.sql', to: '0068_a.sql' }];
    expect(migrations(line, renames)).toEqual([]);
    expect(migrations(line, [])).toHaveLength(1);
    expect(migrations('M\tsupabase/migrations/0067_a.sql', renames)).toHaveLength(1);
  });
});

describe('migration numbers', () => {
  const numbers = (base, here, renames = []) =>
    call('check-migrations.mjs', 'numberProblems', base, here, renames);

  test('two files with one number fail', () => {
    const here = ['0066_a.sql', '0067_b.sql', '0067_c.sql'];
    expect(numbers(['0066_a.sql', '0067_b.sql'], here)).toEqual([
      '0067_b.sql and 0067_c.sql share the number 0067.',
      expect.stringContaining('0067_c.sql is new here'),
    ]);
  });

  test('a new file must be numbered above the base, as main moves on', () => {
    expect(numbers(['0066_a.sql'], ['0066_a.sql', '0067_b.sql'])).toEqual([]);
    // Another PR merged 0067 meanwhile: this branch's 0067 is now behind.
    expect(numbers(['0066_a.sql', '0067_x.sql'], ['0066_a.sql', '0067_b.sql'])).toHaveLength(2);
    expect(
      numbers(['0066_a.sql', '0067_x.sql'], ['0066_a.sql', '0067_x.sql', '0068_b.sql']),
    ).toEqual([]);
  });

  test('a new file above the base still waits for a base file that the branch has not seen', () => {
    expect(numbers(['0066_a.sql', '0067_x.sql'], ['0066_a.sql', '0068_b.sql'])).toEqual([
      expect.stringContaining("hasn't seen (0067_x.sql)"),
    ]);
    // The owner approved another number for it, to repair two with the same one.
    const renames = [{ from: '0067_x.sql', to: '0069_x.sql' }];
    const base = ['0066_a.sql', '0067_x.sql', '0068_b.sql'];
    expect(numbers(base, ['0066_a.sql', '0068_b.sql', '0069_x.sql'], renames)).toEqual([]);
    // Without a migration of its own, the branch can't bring back an older function.
    expect(numbers(['0066_a.sql', '0067_x.sql'], ['0066_a.sql'])).toEqual([]);
  });
});
