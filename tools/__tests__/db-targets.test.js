// Which project a script run with --env dev or --env prod may use. The two real projects are
// in apps/mobile/backends.json. No test here gives a script a database URL, so none can connect.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const backends = JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/backends.json'), 'utf8'));
const refOf = (backend) => /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(backend.url)[1];
const DEV = refOf(backends.development);
const LIVE = refOf(backends.production);
const direct = (ref) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;

function checkTarget(...args) {
  const mod = path.join(root, 'tools/db/migrate-lib.mjs');
  const code = `import { checkTarget } from ${JSON.stringify(mod)};
    process.stdout.write(JSON.stringify(checkTarget(...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

describe('checkTarget', () => {
  it('refuses the live project for dev, and the dev project for prod', () => {
    expect(checkTarget('dev', LIVE, direct(LIVE))).toEqual([
      'SUPABASE_DEV_REF is the live project in apps/mobile/backends.json, not dev. ' +
        "Put the dev project's values in .env.dev, or use --env prod.",
    ]);
    expect(checkTarget('prod', DEV, direct(DEV))).toEqual([
      'SUPABASE_PROD_REF is the dev project in apps/mobile/backends.json, not live. ' +
        "Put the live project's values in .env.prod, or use --env dev.",
    ]);
  });

  it('takes each project under its own name, and a project of your own under either', () => {
    expect(checkTarget('dev', DEV, direct(DEV))).toEqual([]);
    expect(checkTarget('prod', LIVE, direct(LIVE))).toEqual([]);
    const own = 'abcdefghijklmnopqrst';
    expect(checkTarget('dev', own, direct(own))).toEqual([]);
    expect(checkTarget('prod', own, direct(own))).toEqual([]);
  });
});

describe('the scripts that take --env', () => {
  const SCRIPTS = [
    ['db/migrate.mjs', 'status'],
    ['db/migrate.mjs', 'plan'],
    ['db/migrate.mjs', 'apply'],
    ['db/migrate.mjs', 'verify'],
    ['db/bootstrap.mjs', 'invites', '--count', '1'],
    ['db/bootstrap.mjs', 'admin', '--email', 'a@example.com'],
    ['db/import-library.mjs'],
    ['feedback/links.mjs', '--ref', '7KQ-4M2'],
    ['feedback/contact.mjs', '--ref', '7KQ-4M2'],
  ];
  const run = ([script, ...args], env, vars) =>
    spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args, '--env', env], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...vars },
      input: '',
    });

  it.each(SCRIPTS)('%s %s stops at the other project', (...command) => {
    const dev = run(command, 'dev', { SUPABASE_DEV_REF: LIVE });
    expect([dev.status, dev.stderr]).toEqual([
      1,
      expect.stringMatching(/SUPABASE_DEV_REF is the live project/),
    ]);
    const prod = run(command, 'prod', { SUPABASE_PROD_REF: DEV });
    expect([prod.status, prod.stderr]).toEqual([
      1,
      expect.stringMatching(/SUPABASE_PROD_REF is the dev project/),
    ]);
  });

  it('are all in the list above', () => {
    const takesEnv = ['db', 'feedback'].flatMap((dir) =>
      fs
        .readdirSync(path.join(root, 'scripts', dir))
        .filter((f) => f.endsWith('.mjs'))
        .map((f) => `${dir}/${f}`)
        .filter((f) =>
          /^\/\/ {3}node .*--env dev\|prod/m.test(
            fs.readFileSync(path.join(root, 'scripts', f), 'utf8'),
          ),
        ),
    );
    expect(takesEnv.sort()).toEqual([...new Set(SCRIPTS.map(([script]) => script))].sort());
    // Nothing else in scripts/ reads the environments' names for itself.
    const others = fs
      .readdirSync(path.join(root, 'scripts'), { recursive: true })
      .filter((f) => /\.m?js$/.test(f) && !takesEnv.includes(f) && f !== 'feedback/lookup.mjs')
      .filter((f) => /--env\b/.test(fs.readFileSync(path.join(root, 'scripts', f), 'utf8')));
    expect(others).toEqual([]);
  });
});
