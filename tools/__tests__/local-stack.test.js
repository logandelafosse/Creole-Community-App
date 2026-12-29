const fs = require('node:fs');
const path = require('node:path');
const { callEsm } = require('./helpers/esm');

const root = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const call = (fn, ...args) =>
  callEsm(path.join(root, 'tools/local/stack-lib.mjs'), fn, args, { outcome: true });

describe('local stack helpers', () => {
  const status = { API_URL: 'http://127.0.0.1:54321', PUBLISHABLE_KEY: 'sb_publishable_x' };

  it('points the app at the local API', () => {
    expect(call('appEnv', status).ok).toEqual({
      EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
    });
  });

  it('swaps the host for an emulator or phone', () => {
    expect(call('appEnv', status, '10.0.2.2').ok.EXPO_PUBLIC_SUPABASE_URL).toBe(
      'http://10.0.2.2:54321',
    );
  });

  it('falls back to the anon key on older CLIs', () => {
    const env = call('appEnv', { API_URL: status.API_URL, ANON_KEY: 'jwt' }).ok;
    expect(env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe('jwt');
  });

  it('says so when the stack is not running', () => {
    expect(call('appEnv', {}).error).toMatch(/Is the stack running/);
  });

  it('writes one line per setting', () => {
    const text = call('envFile', { A: '1', B: '2' }).ok;
    expect(text).toMatch(/\nA=1\nB=2\n$/);
  });

  it('reads --host and refuses odd values', () => {
    expect(call('hostArg', ['--host', '192.168.1.20']).ok).toBe('192.168.1.20');
    expect(call('hostArg', []).ok).toBeUndefined();
    expect(call('hostArg', ['--host', 'a;b']).error).toMatch(/--host/);
  });

  it('uses the Supabase CLI version that CI pins', () => {
    const version = /CLI_VERSION = '([\d.]+)'/.exec(read('tools/local/stack-lib.mjs'))[1];
    for (const wf of ['ci.yml', 'local-stack.yml']) {
      expect(read(`.github/workflows/${wf}`)).toContain(`version: ${version}`);
    }
  });

  it('exposes only the api schema and seeds an invite', () => {
    expect(read('supabase/config.toml')).toMatch(/^schemas = \["api"\]$/m);
    expect(read('supabase/seed.sql')).toContain("identity.invite_hash('LOCAL-INVITE')");
  });
});
