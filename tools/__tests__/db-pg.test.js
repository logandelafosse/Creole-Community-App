const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

// pg-lib is ESM; run it in a child Node process and return the JSON result.
function lib(fn, ...args) {
  const mod = path.join(root, 'tools/db/pg-lib.mjs');
  const code = `import * as m from ${JSON.stringify(mod)};
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const REF = 'abcdefghijklmnopqrst';
const direct = `postgresql://postgres:s3cret@db.${REF}.supabase.co:5432/postgres`;

describe('.env files', () => {
  it('reads KEY=VALUE lines, quotes and comments', () => {
    expect(
      lib(
        'parseEnvFile',
        [
          '# dev project',
          '',
          `SUPABASE_DEV_REF=${REF}`,
          `SUPABASE_DEV_DB_URL="${direct}"`,
          "export SUPABASE_DEV_URL='https://x.supabase.co'",
          'PLAIN=value # note',
          'not a line',
        ].join('\n'),
      ),
    ).toEqual({
      SUPABASE_DEV_REF: REF,
      SUPABASE_DEV_DB_URL: direct,
      SUPABASE_DEV_URL: 'https://x.supabase.co',
      PLAIN: 'value',
    });
  });

  it('loads .env.<env> from the repo root without overriding the shell', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-env-'));
    fs.writeFileSync(path.join(dir, '.env.dev'), `A=from-file\nB=from-file\n`);
    const mod = path.join(root, 'tools/db/pg-lib.mjs');
    const code = `import { loadEnvFile } from ${JSON.stringify(mod)};
      const target = { A: 'from-shell' };
      const file = loadEnvFile(${JSON.stringify(dir)}, 'dev', target);
      const none = loadEnvFile(${JSON.stringify(dir)}, 'prod', {});
      const odd = loadEnvFile(${JSON.stringify(dir)}, '../x', {});
      process.stdout.write(JSON.stringify({ file, none, odd, target }));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      file: '.env.dev',
      none: null,
      odd: null,
      target: { A: 'from-shell', B: 'from-file' },
    });
  });
});

describe('connection settings', () => {
  it('uses TLS for a hosted project, as psql does by default', () => {
    const cfg = lib('pgConfig', direct);
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(cfg.connectionString).toBe(direct);
    expect(cfg.connectionTimeoutMillis).toBe(15000);
  });

  it('takes the TLS choice out of the URL so pg cannot override it', () => {
    const cfg = lib('pgConfig', `${direct}?sslmode=require`);
    expect(cfg.connectionString).toBe(direct);
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('skips TLS for a local database or sslmode=disable', () => {
    expect(lib('pgConfig', 'postgresql://postgres@127.0.0.1:54322/postgres').ssl).toBe(false);
    expect(lib('pgConfig', 'postgresql://postgres@localhost/postgres').ssl).toBe(false);
    expect(lib('pgConfig', `${direct}?sslmode=disable`).ssl).toBe(false);
  });

  it('checks the certificate with sslmode=verify-full and a root certificate file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-ca-'));
    const ca = path.join(dir, 'ca.crt');
    fs.writeFileSync(ca, 'CERT');
    const cfg = lib('pgConfig', `${direct}?sslmode=verify-full&sslrootcert=${ca}`);
    expect(cfg.ssl).toEqual({ ca: 'CERT' });
    expect(cfg.connectionString).toBe(direct);
  });
});

describe('query output', () => {
  it('prints rows like psql -t -A', () => {
    const result = {
      rows: [
        ['rls_off', 'kernel.x'],
        [true, null],
        [{ version: '0001' }, 2],
      ],
    };
    expect(lib('rowsText', result)).toBe('rls_off|kernel.x\nt|\n{"version":"0001"}|2');
  });

  it('uses the last result of a script with several statements', () => {
    expect(lib('rowsText', [{ rows: [['a']] }, { rows: [] }])).toBe('');
    expect(lib('rowsText', [{ rows: [] }, { rows: [['b'], ['c']] }])).toBe('b\nc');
  });

  it('shows a database error as psql would', () => {
    expect(
      lib('pgErrorText', { message: 'kv:not_found', severity: 'ERROR', hint: 'sign up' }),
    ).toBe('ERROR:  kv:not_found\nHINT:  sign up');
  });
});
