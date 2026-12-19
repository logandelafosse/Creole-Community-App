const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

// bootstrap-lib is ESM; run it in a child Node process and return the JSON result.
function lib(fn, ...args) {
  const mod = path.join(root, 'tools/db/bootstrap-lib.mjs');
  const code = `import * as m from ${JSON.stringify(mod)};
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const REF = 'abcdefghijklmnopqrst';
const OTHER = 'zzzzzzzzzzzzzzzzzzzz';
const direct = (ref) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;

describe('bootstrap arguments', () => {
  const parse = (...argv) => lib('parseBootstrapArgs', argv);

  it('reads an invite batch', () => {
    expect(parse('invites', '--env', 'dev', '--count', '25')).toEqual({
      command: 'invites',
      env: 'dev',
      count: 25,
      maxUses: 1,
    });
    expect(
      parse('invites', '--env', 'prod', '--count', '5', '--max-uses', '3', '--confirm', REF),
    ).toEqual({ command: 'invites', env: 'prod', count: 5, maxUses: 3, confirm: REF });
  });

  it('keeps a batch between 1 and 500 codes of 1 to 10000 uses', () => {
    expect(parse('invites', '--env', 'dev').error).toMatch(/--count/);
    expect(parse('invites', '--env', 'dev', '--count', '0').error).toMatch(/--count/);
    expect(parse('invites', '--env', 'dev', '--count', '501').error).toMatch(/--count/);
    expect(parse('invites', '--env', 'dev', '--count', '2x').error).toMatch(/--count/);
    expect(parse('invites', '--env', 'dev', '--count', '2', '--max-uses', '0').error).toMatch(
      /--max-uses/,
    );
  });

  it('reads the first admin by sign-in email', () => {
    expect(parse('admin', '--env', 'dev', '--email', 'owner@example.com')).toEqual({
      command: 'admin',
      env: 'dev',
      email: 'owner@example.com',
    });
  });

  it('needs an email that looks like one', () => {
    expect(parse('admin', '--env', 'dev').error).toMatch(/--email/);
    expect(parse('admin', '--env', 'dev', '--email', 'not-an-email').error).toMatch(/--email/);
  });

  it('refuses unknown commands, arguments and environments', () => {
    expect(parse().error).toMatch(/Usage/);
    expect(parse('seed', '--env', 'dev').error).toMatch(/Usage/);
    expect(parse('invites', '--env', 'dev', '--count', '1', '--codes', 'x').error).toMatch(
      /Unknown argument: --codes/,
    );
    expect(parse('invites', '--env', 'staging', '--count', '1').error).toMatch(/--env/);
    expect(parse('admin', '--email', 'owner@example.com').error).toMatch(/--env/);
  });
});

describe('bootstrap errors', () => {
  const message = (stderr) => lib('errorMessage', stderr);

  it('explains the database refusals in plain words', () => {
    expect(message('ERROR:  kv:not_found')).toMatch(/No account signs in with that email/);
    expect(message('ERROR:  kv:not_active')).toMatch(/finished sign-up/);
    expect(message('ERROR:  kv:admin_exists')).toMatch(/already has an admin/);
    expect(message('ERROR:  kv:invalid')).toMatch(/more than one account|not valid/);
  });

  it('hides passwords in anything else', () => {
    const text = message(`could not connect to ${direct(REF)}`);
    expect(text).not.toContain('s3cret');
  });
});

describe('bootstrap.mjs', () => {
  const run = (args, env) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/db/bootstrap.mjs'), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
      input: '',
    });

  it('stops on prod without the confirmation, before connecting', () => {
    const res = run(['invites', '--env', 'prod', '--count', '5'], {
      SUPABASE_PROD_REF: REF,
      SUPABASE_PROD_DB_URL: direct(REF),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/Stopped: prod needs the prod project ref/);
    expect(res.stdout + res.stderr).not.toContain('s3cret');
  });

  it('stops on prod with the wrong confirmation', () => {
    const res = run(['admin', '--env', 'prod', '--email', 'a@example.com', '--confirm', OTHER], {
      SUPABASE_PROD_REF: REF,
      SUPABASE_PROD_DB_URL: direct(REF),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/Stopped: prod needs the prod project ref/);
  });

  it('refuses a dev URL that points at another project', () => {
    const res = run(['invites', '--env', 'dev', '--count', '1'], {
      SUPABASE_DEV_REF: REF,
      SUPABASE_DEV_DB_URL: direct(OTHER),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/points at project/);
    expect(res.stderr).not.toContain('s3cret');
  });

  it('prints its usage for bad arguments', () => {
    const res = run(['invites', '--env', 'dev'], {});
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--count/);
  });
});
