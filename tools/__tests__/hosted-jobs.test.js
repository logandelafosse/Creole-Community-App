// The jobs that run on a hosted project from GitHub (tools/hosted). No test here has a
// database address or a token that works, so none can reach a project.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const RUN = path.join(root, 'tools/hosted/run.mjs');
const backends = JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/backends.json'), 'utf8'));
const refOf = (backend) => /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(backend.url)[1];
const DEV = refOf(backends.development);
const LIVE = refOf(backends.production);
const pooler = (ref) =>
  `postgresql://postgres.${ref}:s3cret%23@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;

// The helpers are ESM; run them in a child Node process and return the JSON result.
function lib(file, fn, ...args) {
  const code = `import * as m from ${JSON.stringify(path.join(root, file))};
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}
const hosted = (fn, ...args) => lib('tools/hosted/hosted-lib.mjs', fn, ...args);

/** run.mjs with only the environment given. */
const runJob = (args, env = {}) =>
  spawnSync(process.execPath, [RUN, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });

describe('what a job may start with', () => {
  test('an unknown job or target is refused', () => {
    for (const args of [
      [],
      ['migrate'],
      ['migrate', 'prod'],
      ['drop', 'dev'],
      ['toString', 'dev'],
    ]) {
      const res = runJob(args, { SUPABASE_DB_URL: pooler(DEV) });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/^Usage: run\.mjs/);
    }
  });

  test('a missing secret is named, with the environment it belongs in', () => {
    const res = runJob(['cron-secret', 'live'], { SUPABASE_DB_URL: pooler(LIVE) });
    expect(res.status).toBe(1);
    expect(res.stderr.trim()).toBe(
      'The GitHub environment "live" has no secret SUPABASE_ACCESS_TOKEN.',
    );
  });

  test.each(['check', 'migrate', 'library', 'cron-secret'])(
    "%s refuses the other project's database, and never shows the password",
    (job) => {
      const secrets = {
        SUPABASE_ACCESS_TOKEN: 'sbp_fc_test',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      };
      for (const [target, ref] of [
        ['dev', LIVE],
        ['live', DEV],
      ]) {
        const res = runJob([job, target], { ...secrets, SUPABASE_DB_URL: pooler(ref) });
        expect(res.status).toBe(1);
        expect(res.stderr).toMatch(`points at project ${ref}`);
        expect(res.stdout + res.stderr).not.toMatch(/s3cret|sbp_fc|sb_publishable/);
      }
    },
  );
});

describe('what a script gets', () => {
  const secrets = {
    PATH: '/bin',
    HOME: '/home/x',
    SUPABASE_DB_URL: pooler(LIVE),
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SUPABASE_ACCESS_TOKEN: 'sbp_fc_test',
    GH_TOKEN: 'ghs_test',
  };

  test("only the names it reads, for its own project, and the public log's setting", () => {
    expect(hosted('scriptEnv', 'live', backends.production, secrets)).toEqual({
      PATH: '/bin',
      HOME: '/home/x',
      KV_PUBLIC_LOG: '1',
      SUPABASE_PROD_REF: LIVE,
      SUPABASE_PROD_DB_URL: pooler(LIVE),
      SUPABASE_PROD_URL: backends.production.url,
      SUPABASE_PROD_PUBLISHABLE_KEY: 'sb_publishable_test',
    });
  });

  test('live is confirmed only for a job that writes, dev never', () => {
    const args = (...a) => hosted('scriptArgs', ...a);
    expect(args('live', backends.production, ['apply'], true)).toEqual([
      'apply',
      '--env',
      'prod',
      '--confirm',
      LIVE,
    ]);
    expect(args('live', backends.production, ['plan'])).toEqual(['plan', '--env', 'prod']);
    expect(args('dev', backends.development, ['apply'], true)).toEqual(['apply', '--env', 'dev']);
  });
});

describe('the public log', () => {
  const error = {
    severity: 'ERROR',
    code: '23505',
    message: 'duplicate key value violates unique constraint "accounts_email_key"',
    detail: 'Key (email)=(ana@example.com) already exists.',
    hint: 'ana@example.com',
    where: 'SQL statement "insert ... ana@example.com"',
    schema: 'identity',
    table: 'accounts',
    constraint: 'accounts_email_key',
  };

  test("shows an error's code and our own object names, not what it says", () => {
    const text = lib('tools/db/pg-lib.mjs', 'pgErrorText', error, true);
    expect(text).toMatch(/^ERROR: {2}code 23505, schema identity, table accounts, constraint /);
    expect(text).not.toMatch(/example\.com|duplicate/);
    // On the owner's computer, everything.
    expect(lib('tools/db/pg-lib.mjs', 'pgErrorText', error, false)).toMatch(/ana@example\.com/);
  });

  test('every script in scripts/db that a job runs writes errors through pgErrorText', () => {
    for (const file of ['migrate.mjs', 'import-library.mjs']) {
      const text = fs.readFileSync(path.join(root, 'scripts/db', file), 'utf8');
      expect(text).toMatch(/pgErrorText\(err\)/);
      expect(text).not.toMatch(/err\.(detail|hint|where)/);
    }
  });

  test("verify counts what it found and doesn't name it, and cron-secret runs on GitHub only", () => {
    const migrate = fs.readFileSync(path.join(root, 'scripts/db/migrate.mjs'), 'utf8');
    const verify = migrate.slice(migrate.indexOf('async function verify'));
    const [hidden, named] = [/=== '1'\) \{[^}]*issues\.length\} problem/, /issues\.join/];
    expect(verify).toMatch(hidden);
    expect(verify.search(hidden)).toBeLessThan(verify.search(named));

    const res = runJob(['cron-secret', 'dev'], {
      SUPABASE_DB_URL: pooler(DEV),
      SUPABASE_ACCESS_TOKEN: 'sbp_fc_test',
    });
    expect(res.status).toBe(1);
    expect(res.stderr.trim()).toBe('cron-secret runs on GitHub only.');
    expect(res.stdout).toBe('');
  });

  test('on GitHub, the password is hidden as written and as decoded, before anything else', () => {
    const res = runJob(['check', 'dev'], {
      GITHUB_ACTIONS: 'true',
      SUPABASE_DB_URL: pooler(LIVE),
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    });
    expect(res.stdout.split('\n').slice(0, 2)).toEqual([
      '::add-mask::s3cret%2523',
      '::add-mask::s3cret#',
    ]);
    expect(hosted('passwordsIn', 'not a url')).toEqual([]);
    expect(hosted('passwordsIn', 'postgres://u:100%@h/db')).toEqual(['100%']);
  });
});

describe("the GitHub environment's own rules", () => {
  const main = [{ name: 'main', type: 'branch' }];
  const policy = {
    can_admins_bypass: false,
    deployment_branch_policy: { custom_branch_policies: true },
  };
  const live = {
    ...policy,
    protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'o' } }] },
    ],
  };

  test('both need main as their only branch and rules nobody can skip; live also a reviewer', () => {
    expect(hosted('environmentProblems', 'dev', policy, main)).toEqual([]);
    expect(hosted('environmentProblems', 'live', live, main, 'o')).toEqual([]);
    for (const [environment, owner] of [
      [policy, 'o'],
      [live, 'someone-else'],
      [live, undefined],
    ]) {
      expect(hosted('environmentProblems', 'live', environment, main, owner)).toEqual([
        "its only required reviewer must be the repo's owner",
      ]);
    }
    const locksHimOut = {
      ...live,
      protection_rules: [{ ...live.protection_rules[0], prevent_self_review: true }],
    };
    expect(hosted('environmentProblems', 'owner-review', live, main, 'o')).toEqual([]);
    expect(hosted('environmentProblems', 'owner-review', locksHimOut, main, 'o')).toHaveLength(1);
    expect(
      hosted('environmentProblems', 'dev', { ...policy, can_admins_bypass: true }, main),
    ).toEqual(['administrators must not be able to bypass its rules']);
  });

  test('any other branch rule is refused', () => {
    for (const branches of [
      [],
      null,
      [...main, { name: 'claude/*', type: 'branch' }],
      [{ name: '*', type: 'branch' }],
      [{ name: 'main', type: 'tag' }],
    ]) {
      expect(hosted('environmentProblems', 'dev', policy, branches)).toHaveLength(1);
    }
    // What GitHub makes by itself when the environment is missing.
    expect(
      hosted('environmentProblems', 'dev', { ...policy, deployment_branch_policy: null }),
    ).toHaveLength(1);
  });

  /** `run.mjs guard` against a stand-in for GitHub's API. */
  async function guard(target, answers) {
    const server = http.createServer((req, res) => {
      const body = answers[req.url.split('?')[0]];
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body ?? {}));
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const child = spawn(process.execPath, [RUN, 'guard', target], {
      env: {
        PATH: process.env.PATH,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_REPOSITORY_OWNER: 'o',
        GH_TOKEN: 'ghs_test',
      },
    });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (text += d));
    const status = await new Promise((done) => child.on('close', done));
    await new Promise((done) => server.close(done));
    return { status, text };
  }

  test('guard reads both from GitHub and stops an unsafe or missing one', async () => {
    const at = '/repos/o/r/environments/live';
    const rules = { [`${at}/deployment-branch-policies`]: { branch_policies: main } };
    expect(await guard('live', { [at]: live, ...rules })).toMatchObject({ status: 0 });
    const open = await guard('live', { [at]: { ...live, protection_rules: [] }, ...rules });
    expect(open.status).toBe(1);
    expect(open.text).toMatch(/only required reviewer must be/);
    const missing = await guard('live', {});
    expect(missing.status).toBe(1);
    expect(missing.text).toMatch(/no GitHub environment "live" yet/);
  });
});

describe('the check on Expo before a build', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/package.json')));
  const config = fs.readFileSync(path.join(root, 'apps/mobile/app.config.ts'), 'utf8');
  const OURS = /EAS_PROJECT_ID = '([^']+)'/.exec(config)[1];
  const { development, production } = backends;
  const hook = (env) =>
    spawnSync('sh', ['-c', scripts['eas-build-pre-install']], {
      cwd: path.join(root, 'apps/mobile'),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, EAS_BUILD_PROJECT_ID: OURS, ...env },
    });
  const settings = (backend, key = 'sb_publishable_for_a_test') => ({
    EXPO_PUBLIC_SUPABASE_URL: backend.url,
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
  });

  test("passes with the project's own settings, for each profile of eas.json", () => {
    const { build } = JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/eas.json')));
    for (const { env } of Object.values(build)) {
      const backend = env.APP_VARIANT === 'production' ? production : development;
      expect(hook({ ...env, ...settings(backend) }).status).toBe(0);
    }
  });

  test('stops a mix of dev and live, a missing value and a server key', () => {
    const dev = { APP_VARIANT: 'development' };
    expect(hook({ ...dev, ...settings(production) }).status).toBe(1);
    expect(hook({ APP_VARIANT: 'production', ...settings(development) }).status).toBe(1);
    expect(hook(dev).stderr).toMatch(/EXPO_PUBLIC_SUPABASE_URL is missing/);
    const secret = hook({ ...dev, ...settings(development, 'sb_secret_abcdefghijkl') });
    expect(secret.status).toBe(1);
    expect(secret.stderr).not.toMatch(/abcdefghijkl/);
  });

  test('leaves a copy of the app on another Expo project alone', () => {
    const own = { EAS_BUILD_PROJECT_ID: '00000000-0000-4000-8000-000000000000' };
    expect(hook({ ...own, EXPO_PUBLIC_SUPABASE_URL: 'https://x.example' }).status).toBe(0);
    expect(hook(own).status).toBe(0);
  });
});
