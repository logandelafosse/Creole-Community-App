const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const backends = JSON.parse(read('apps/mobile/backends.json'));
const eas = JSON.parse(read('apps/mobile/eas.json'));

const DEV = 'sb_publishable_dev-test-value';
const LIVE = 'sb_publishable_live-test-value';
const URL_NAME = 'EXPO_PUBLIC_SUPABASE_URL';
const KEY_NAME = 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY';

// app-lib is ESM; run it in a child Node process and return the JSON result.
function lib(expression) {
  const mod = path.join(root, 'tools/app/app-lib.mjs');
  const code = `import * as m from ${JSON.stringify(mod)};
    process.stdout.write(JSON.stringify(${expression}) ?? 'null');`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}
const call = (fn, ...args) => lib(`m.${fn}(...${JSON.stringify(args)})`);

describe('app command helpers', () => {
  test('each database names a real version, build profile and Expo environments', () => {
    const targets = lib('m.TARGETS');
    expect(Object.keys(targets)).toEqual(['dev', 'live']);
    for (const t of Object.values(targets)) {
      expect(backends[t.variant].url).toMatch(/^https:\/\/[a-z]{20}\.supabase\.co$/);
      expect(eas.build[t.profile].env.APP_VARIANT).toBe(t.variant);
      expect(eas.build[t.profile].environment).toBe(t.environments[0]);
    }
    // Every build profile's environment belongs to the database of its version.
    for (const p of Object.values(eas.build)) {
      const owner = Object.values(targets).find((t) => t.environments.includes(p.environment));
      expect(owner.variant).toBe(p.env.APP_VARIANT);
    }
  });

  test('the TestFlight build is a store build of the dev version, on dev', () => {
    const profile = eas.build[lib('m.TESTFLIGHT')];
    const { dev } = lib('m.TARGETS');
    expect(profile.distribution).toBe('store');
    expect(profile.autoIncrement).toBe(true);
    expect(profile.env.APP_VARIANT).toBe(dev.variant);
    // The environment that the build command checks before it builds.
    expect(profile.environment).toBe(dev.environments[0]);
  });

  test('accepts only a publishable key, and never repeats what was pasted', () => {
    expect(call('keyProblem', DEV)).toBeNull();
    for (const bad of ['', 'hello', `${DEV} x`, 'sb_secret_abcdefghijklmnop', 'eyJhbGciOi.x.y']) {
      const problem = call('keyProblem', bad);
      expect(problem).toContain('sb_publishable_');
      if (bad) expect(problem).not.toContain(bad);
    }
  });

  test('a refused key is wrong; no answer leaves it unknown', () => {
    expect(call('keyVerdict', { schemas: ['public'] })).toBe('ok');
    expect(call('keyVerdict', { error: 'HTTP 401: Invalid API key.' })).toBe('wrong');
    expect(call('keyVerdict', { error: 'the request failed: timeout' })).toBe('unknown');
    expect(call('keyVerdict', { error: 'HTTP 4010: odd' })).toBe('unknown');
  });

  test("finds an Expo environment that isn't set to its database", () => {
    const { development: dev, production: live } = backends;
    const right = { [URL_NAME]: live.url, [KEY_NAME]: LIVE };
    expect(call('envProblems', live, right, LIVE)).toEqual([]);
    expect(call('envProblems', live, { ...right, [URL_NAME]: `${live.url}/` }, LIVE)).toEqual([]);
    expect(call('envProblems', live, right, null)).toEqual([]);
    expect(call('envProblems', live, {}, LIVE)).toEqual([
      `${URL_NAME} is missing`,
      `${KEY_NAME} is missing`,
    ]);
    const mixed = call('envProblems', live, { [URL_NAME]: dev.url, [KEY_NAME]: DEV }, LIVE);
    expect(mixed).toHaveLength(2);
    expect(mixed.join()).not.toContain(DEV);
  });

  test('opens Expo Go unless another way is asked for', () => {
    expect(call('startArgs', [])).toEqual(['expo', 'start', '--go']);
    expect(call('startArgs', ['--tunnel'])).toEqual(['expo', 'start', '--go', '--tunnel']);
    expect(call('startArgs', ['--web'])).toEqual(['expo', 'start', '--web']);
    expect(call('startArgs', ['--dev-client'])).toEqual(['expo', 'start', '--dev-client']);
  });

  test('builds for Android unless told otherwise', () => {
    const android = ['build', '--platform', 'android', '--profile', 'preview'];
    expect(call('buildArgs', 'preview', [])).toEqual(android);
    expect(call('buildArgs', 'preview', ['--no-wait'])).toEqual([...android, '--no-wait']);
    expect(call('buildArgs', 'production', ['ios', '--no-wait'])).toEqual([
      'build',
      '--platform',
      'ios',
      '--profile',
      'production',
      '--no-wait',
    ]);
  });

  test('takes the platform as an option too, once', () => {
    for (const args of [['--platform', 'ios'], ['-p', 'ios'], ['--platform=ios']]) {
      expect(call('buildArgs', 'preview', args)).toEqual([
        'build',
        '--profile',
        'preview',
        ...args,
      ]);
    }
  });

  test('TestFlight is always for iPhones', () => {
    const ios = ['build', '--platform', 'ios', '--profile', 'testflight'];
    expect(call('buildArgs', 'testflight', [])).toEqual(ios);
    expect(call('buildArgs', 'testflight', ['--auto-submit'])).toEqual([...ios, '--auto-submit']);
  });

  test('only a missing variable counts as already deleted', () => {
    const args = ['env:delete', '--variable-name', URL_NAME];
    expect(call('alreadyGone', args, `Variable "${URL_NAME}" not found.`)).toBe(true);
    expect(call('alreadyGone', args, 'npm error 404 Not Found - eas-cli')).toBe(false);
  });

  test('clears both settings everywhere before it sets each environment', () => {
    const keys = { DEV_PUBLISHABLE_KEY: DEV, LIVE_PUBLISHABLE_KEY: LIVE };
    const { remove, set } = call('expoChanges', backends, keys);
    expect(remove).toHaveLength(6);
    expect(set).toHaveLength(4);
    for (const args of set) {
      const production = args.includes('production');
      expect(production).toBe(!args.includes('preview') && !args.includes('development'));
      const { url } = production ? backends.production : backends.development;
      expect([url, production ? LIVE : DEV]).toContain(args[args.indexOf('--value') + 1]);
    }
  });
});

// The script itself, in a copy of the folders it needs, with a stand-in npx
// that writes down each call and plays Expo's environments.
describe('app commands', () => {
  let dir;
  const file = (p) => path.join(dir, p);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-commands-'));
    for (const p of ['tools/app', 'tools/db']) {
      fs.cpSync(path.join(root, p), file(p), { recursive: true });
    }
    fs.mkdirSync(file('apps/mobile'), { recursive: true });
    fs.mkdirSync(file('bin'));
    fs.copyFileSync(
      path.join(root, 'apps/mobile/backends.json'),
      file('apps/mobile/backends.json'),
    );
    fs.writeFileSync(
      file('bin/npx'),
      `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const db = ${JSON.stringify(path.join(dir, 'expo.json'))};
const vars = fs.existsSync(db) ? JSON.parse(fs.readFileSync(db, 'utf8')) : [];
const save = () => fs.writeFileSync(db, JSON.stringify(vars));
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => k === 'APP_VARIANT' || k.startsWith('EXPO_PUBLIC_')));
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.jsonl'))},
  JSON.stringify({ args, env, cwd: process.cwd() }) + '\\n');
const all = (name) => args.filter((_, i) => args[i - 1] === name);
const command = args[2];
const broken = process.env.BREAK;
if (broken && broken === command + ' ' + (all('--variable-environment')[0] ?? '')) {
  console.error('network timeout');
  process.exit(1);
}
if (command === 'env:exec') {
  const values = vars.filter((v) => v.environments.includes(args[3]));
  const res = spawnSync(args[4], { shell: true, stdio: 'inherit', env: {
    ...process.env, ...Object.fromEntries(values.map((v) => [v.name, v.value])) } });
  process.exit(res.status);
} else if (command === 'env:delete') {
  const [name] = all('--variable-name');
  const [environment] = all('--variable-environment');
  const i = vars.findIndex((v) => v.name === name && v.environments.includes(environment));
  if (i === -1) { console.error('Variable "' + name + '" not found.'); process.exit(1); }
  vars.splice(i, 1);
  save();
} else if (command === 'env:set') {
  vars.push({ name: all('--name')[0], value: all('--value')[0], environments: all('--environment') });
  save();
}
`,
      { mode: 0o755 },
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const saveKeys = () =>
    fs.writeFileSync(
      file('apps/mobile/.env.keys'),
      `DEV_PUBLISHABLE_KEY=${DEV}\nLIVE_PUBLISHABLE_KEY=${LIVE}\n`,
    );
  const setExpo = (vars) => fs.writeFileSync(file('expo.json'), JSON.stringify(vars));
  const calls = () =>
    fs.existsSync(file('calls.jsonl'))
      ? fs
          .readFileSync(file('calls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];

  // fetch is replaced so that no test reaches a hosted project.
  function app(args, { schemas = ['api'], status = 406, env = {} } = {}) {
    const refused = `globalThis.fetch = async () => ({ status: 401, text: async () =>
      JSON.stringify({ message: 'Invalid API key' }) });`;
    const listed = `globalThis.fetch = async () => ({ status: 406, text: async () => JSON.stringify({
      code: 'PGRST106', message: 'x', hint: 'Only the following schemas are exposed: ${schemas.join(', ')}' }) });`;
    fs.writeFileSync(file('fetch.mjs'), status === 401 ? refused : listed);
    const res = spawnSync(
      process.execPath,
      ['--import', file('fetch.mjs'), file('tools/app/app.mjs'), ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        input: '',
        env: { ...process.env, ...env, PATH: `${file('bin')}${path.delimiter}${process.env.PATH}` },
      },
    );
    return { status: res.status, text: res.stdout + res.stderr };
  }

  test('dev starts Expo Go on dev, whatever the shell says', () => {
    saveKeys();
    const env = { [URL_NAME]: backends.production.url, APP_VARIANT: 'production' };
    expect(app(['run', 'dev', '--tunnel'], { env }).status).toBe(0);
    const [start] = calls();
    expect(start.args).toEqual(['expo', 'start', '--go', '--clear', '--tunnel']);
    expect(fs.realpathSync(start.cwd)).toBe(fs.realpathSync(file('apps/mobile')));
    expect(start.env).toMatchObject({
      APP_VARIANT: 'development',
      [URL_NAME]: backends.development.url,
      [KEY_NAME]: DEV,
      EXPO_PUBLIC_FAKE_ACCOUNT: '0',
    });
    // The same database again keeps the cache.
    app(['run', 'dev']);
    expect(calls()[1].args).toEqual(['expo', 'start', '--go']);
  });

  test('without the key it says what to run, and starts nothing', () => {
    const res = app(['run', 'dev']);
    expect(res.status).toBe(1);
    expect(res.text).toContain('npm run setup:keys');
    expect(calls()).toEqual([]);
  });

  test.each(['run', 'build'])('%s live needs a typed yes', (command) => {
    saveKeys();
    const res = app([command, 'live']);
    expect(res.status).toBe(1);
    expect(res.text).toContain('LIVE database');
    expect(calls()).toEqual([]);
  });

  test('live stops while its database has no migrations', () => {
    saveKeys();
    const res = app(['run', 'live'], { schemas: ['public', 'graphql_public'] });
    expect(res.status).toBe(1);
    expect(res.text).toContain("isn't set up yet");
    expect(calls()).toEqual([]);
  });

  test.each(['dev', 'live'])('a key that %s refuses stops the run and the build', (name) => {
    saveKeys();
    for (const command of ['run', 'build']) {
      const res = app([command, name], { status: 401 });
      expect(res.status).toBe(1);
      expect(res.text).toContain('refused the saved key');
    }
    expect(calls()).toEqual([]);
  });

  test('build:dev builds when Expo is set to dev', () => {
    setExpo([
      { name: URL_NAME, value: backends.development.url, environments: ['preview'] },
      { name: KEY_NAME, value: DEV, environments: ['preview'] },
    ]);
    expect(app(['build', 'dev']).status).toBe(0);
    const last = calls().at(-1);
    expect(last.args.join(' ')).toBe(
      `--yes ${lib('m.EAS_CLI')} build --platform android --profile preview`,
    );
  });

  test('build:testflight builds for iPhones when Expo is set to dev, and passes options on', () => {
    setExpo([
      { name: URL_NAME, value: backends.development.url, environments: ['preview'] },
      { name: KEY_NAME, value: DEV, environments: ['preview'] },
    ]);
    const res = app(['testflight', '--auto-submit']);
    expect(res.status).toBe(0);
    expect(res.text).not.toContain('LIVE');
    expect(calls().at(-1).args.join(' ')).toBe(
      `--yes ${lib('m.EAS_CLI')} build --platform ios --profile testflight --auto-submit`,
    );
  });

  test.each([
    ['build:dev', ['build', 'dev']],
    ['build:testflight', ['testflight']],
  ])("%s builds nothing when Expo's settings are wrong or missing", (_name, command) => {
    // The shell's own value must not hide a missing one on Expo.
    const env = { [URL_NAME]: backends.development.url, [KEY_NAME]: DEV };
    expect(app(command, { env }).status).toBe(1);
    setExpo([
      { name: URL_NAME, value: backends.production.url, environments: ['preview'] },
      { name: KEY_NAME, value: LIVE, environments: ['preview'] },
    ]);
    const res = app(command);
    expect(res.status).toBe(1);
    expect(res.text).toContain('npm run setup:keys');
    expect(calls().some((c) => c.args.includes('build'))).toBe(false);
  });

  test('setup splits a setting that covers every environment, and then changes nothing', () => {
    saveKeys();
    const everywhere = ['production', 'preview', 'development'];
    setExpo([
      { name: URL_NAME, value: backends.development.url, environments: everywhere },
      { name: KEY_NAME, value: DEV, environments: everywhere },
      { name: 'EXPO_PUBLIC_SENTRY_DSN', value: 'kept', environments: ['production'] },
    ]);
    const res = app(['setup']);
    expect(res.text).toContain('Done.');
    expect(res.status).toBe(0);
    expect(res.text).not.toContain(DEV);
    expect(res.text).not.toContain(LIVE);
    const vars = JSON.parse(fs.readFileSync(file('expo.json'), 'utf8'));
    expect(vars).toHaveLength(5);
    const inEnv = (environment) =>
      Object.fromEntries(
        vars.filter((v) => v.environments.includes(environment)).map((v) => [v.name, v.value]),
      );
    expect(inEnv('production')).toEqual({
      [URL_NAME]: backends.production.url,
      [KEY_NAME]: LIVE,
      EXPO_PUBLIC_SENTRY_DSN: 'kept',
    });
    for (const environment of ['preview', 'development']) {
      expect(inEnv(environment)).toEqual({
        [URL_NAME]: backends.development.url,
        [KEY_NAME]: DEV,
      });
    }
    fs.rmSync(file('calls.jsonl'));
    expect(app(['setup']).status).toBe(0);
    expect(calls().some((c) => /env:(set|delete)/.test(c.args.join(' ')))).toBe(false);
  });

  test("setup changes nothing on Expo when it can't read the settings", () => {
    saveKeys();
    const vars = [{ name: URL_NAME, value: 'https://x.example', environments: ['production'] }];
    setExpo(vars);
    const res = app(['setup'], { env: { BREAK: 'env:exec ' } });
    expect(res.status).toBe(1);
    expect(res.text).toContain('Could not read');
    expect(res.text).not.toContain('incomplete');
    expect(JSON.parse(fs.readFileSync(file('expo.json'), 'utf8'))).toEqual(vars);
  });

  test.each(['env:delete preview', 'env:set '])(
    'setup that stops at "%s" says Expo is incomplete, and a second run finishes it',
    (step) => {
      saveKeys();
      setExpo([
        { name: URL_NAME, value: backends.development.url, environments: ['production'] },
        { name: KEY_NAME, value: DEV, environments: ['preview'] },
      ]);
      const res = app(['setup'], { env: { BREAK: step } });
      expect(res.status).toBe(1);
      expect(res.text).toContain("settings are incomplete now. Don't build yet.");
      expect(res.text).not.toContain('Done.');
      expect(app(['setup']).text).toContain('Done.');
    },
  );

  test("setup takes dev's key from .env.local, and asks for the one it can't find", () => {
    fs.writeFileSync(
      file('apps/mobile/.env.local'),
      `${URL_NAME}=${backends.development.url}/\n${KEY_NAME}=${DEV}\n`,
    );
    const res = app(['setup']);
    expect(res.status).toBe(1);
    expect(res.text).toContain('The dev key works.');
    expect(res.text).toContain('Copy the live publishable key');
    expect(res.text).toContain('/settings/api-keys');
    expect(calls()).toEqual([]);
  });
});

test('each app command is an npm script that names a real command', () => {
  const { scripts } = JSON.parse(read('package.json'));
  expect(scripts['build:testflight']).toBe('node tools/app/app.mjs testflight');
  expect(scripts['build:dev']).toBe('node tools/app/app.mjs build dev');
  expect(scripts['build:live']).toBe('node tools/app/app.mjs build live');
});

test('git ignores the file with the keys', () => {
  const res = spawnSync('git', ['check-ignore', '-q', 'apps/mobile/.env.keys'], { cwd: root });
  expect(res.status).toBe(0);
});
