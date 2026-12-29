const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const FEATURES = '.agents/skills/verify-app/features';
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const files = (folder) =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', folder], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file && fs.existsSync(path.join(root, file)));

/** What an expression over the tool's helpers gives. Jest can't load the .mjs file itself. */
function lib(expression) {
  const url = JSON.stringify(`file://${path.join(root, 'tools/member/lib.mjs')}`);
  const code = `const m = await import(${url}); console.log(JSON.stringify(${expression}) ?? 'null')`;
  return JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }),
  );
}

describe('the map of features', () => {
  const page = read(`${FEATURES}/README.md`);
  const rows = [...page.matchAll(/^\| \[([^\]]+)\]\(([\w-]+\.md)\) \| (.+) \|$/gm)].map((row) => ({
    file: row[2],
    screens: [...row[3].matchAll(/`([^`]+)`/g)].map(([, screen]) => screen),
  }));

  test('every screen of the app belongs to one feature. If this fails: add it to the table', () => {
    const screens = files('apps/mobile/app')
      .map((file) => file.replace('apps/mobile/app/', '').replace(/\.tsx$/, ''))
      // Frames around screens, and the two files that only send a link on.
      .filter((name) => !/(^|\/)_layout$|^\+/.test(name));
    expect(rows.flatMap((row) => row.screens).sort()).toEqual(screens.sort());
  });

  test('every feature has a file with the four parts, and every file is in the table', () => {
    const there = files(FEATURES).map((file) => path.basename(file));
    expect(['README.md', ...rows.map((row) => row.file)].sort()).toEqual(there.sort());
    for (const { file } of rows) {
      expect([file, ...read(`${FEATURES}/${file}`).match(/^## .+$/gm)]).toEqual([
        file,
        '## What people can do',
        '## What has to stay true',
        '## Drive it',
        '## Gotchas',
      ]);
    }
  });

  test('every test ID that a file names is in the code', () => {
    const code = [...files('apps/mobile'), ...files('packages')]
      .filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__'))
      .map(read)
      .join('\n');
    // Some are put together, as in `group-${id}` and `${id}-note`: what is put in can be anything.
    const patterns = [...new Set(code.match(/`[\w-]*(?:\$\{[^}`]+\}[\w-]*)+`/g))]
      .filter((text) => /[\w-]{3}/.test(text.replace(/\$\{[^}]+\}/g, '')))
      .map((text) => new RegExp(`^${text.slice(1, -1).replace(/\$\{[^}]+\}/g, '[\\w-]+')}$`));
    const named = rows.flatMap(({ file }) =>
      [...read(`${FEATURES}/${file}`).matchAll(/["`]#([a-z][\w-]+)/g)].map(([, id]) => [file, id]),
    );
    expect(named.length).toBeGreaterThan(50);
    expect(
      named.filter(
        ([, id]) =>
          !code.includes(`'${id}'`) &&
          !code.includes(`"${id}"`) &&
          !patterns.some((p) => p.test(id)),
      ),
    ).toEqual([]);
  });

  test('every step that a file shows is one the tool has', () => {
    const verbs = new Set(lib('Object.keys(m.VERBS)'));
    const cast = lib('Object.keys(m.CAST)').join('|');
    // Somebody new has a number, as in `one-1`.
    const steps = rows.flatMap(({ file }) =>
      [
        ...read(`${FEATURES}/${file}`).matchAll(
          new RegExp(`\`(?:${cast}|[a-z]+-\\d+) ([a-z]+)`, 'g'),
        ),
      ].map(([step, verb]) => ({ step: `${file}: ${step}`, verb })),
    );
    expect(steps.length).toBeGreaterThan(150);
    expect(steps.filter(({ verb }) => !verbs.has(verb))).toEqual([]);
  });
});

describe('npm run member', () => {
  test('a target is a text, a kind and a name, or a test ID, with which one', () => {
    const target = (text) => lib(`m.target(${JSON.stringify(text)})`);
    expect(target('Save')).toEqual({ name: 'Save', nth: null });
    expect(target('Save@2')).toEqual({ name: 'Save', nth: 1 });
    expect(target('button:Save')).toEqual({ role: 'button', name: 'Save', nth: null });
    expect(target('#compose-send')).toEqual({ testId: 'compose-send', nth: null });
    expect(target('Send to a@example.com')).toEqual({ name: 'Send to a@example.com', nth: null });
    expect(target('Note: read this')).toEqual({ name: 'Note: read this', nth: null });
  });

  test('a call to the server has a name, and a file of the app has none', () => {
    const call = (url) => lib(`m.callOf(${JSON.stringify(`http://127.0.0.1:54321${url}`)})`);
    expect(call('/rest/v1/rpc/create_post')).toEqual({ kind: 'data', name: 'create_post' });
    expect(call('/rest/v1/actors?select=*')).toEqual({ kind: 'data', name: 'actors' });
    expect(call('/auth/v1/token?grant_type=x').name).toBe('auth/token');
    expect(call('/storage/v1/object/posts/some-id/feed.jpg').name).toBe(
      'storage/object/posts/some-id',
    );
    expect(call('/_expo/static/js/web/entry.js')).toBeNull();
  });

  test('the same call twice shows, icons do not, and a long screen is cut at a line', () => {
    expect(lib("m.tally(['get_gate', 'my_profile', 'get_gate'])")).toBe('get_gate x2, my_profile');
    expect(lib('m.readable(\'- button "Save": \\uE001 Save\')')).toBe('- button "Save": Save');
    expect(lib("m.cut('one\\ntwo\\nthree', 9)")).toBe('one\ntwo\n… 1 more lines: use "look all"');
    expect(lib("m.cut('one\\ntwo', 9)")).toBe('one\ntwo');
  });

  test('the app is built for this machine, whatever the shell says', () => {
    const shell = {
      PATH: '/bin',
      EXPO_PUBLIC_SUPABASE_URL: 'https://hosted.example',
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'hosted',
      EXPO_PUBLIC_FAKE_ACCOUNT: '1',
      EXPO_PUBLIC_SENTRY_DSN: 'https://crashes.example',
    };
    const local = {
      EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local',
    };
    expect(lib(`m.buildEnv(${JSON.stringify(shell)}, ${JSON.stringify(local)})`)).toEqual({
      PATH: '/bin',
      ...local,
      EXPO_PUBLIC_FAKE_ACCOUNT: '0',
      EXPO_PUBLIC_SENTRY_DSN: '',
      EXPO_NO_TELEMETRY: '1',
      CI: '1',
    });
  });

  test('a stack that was running before is never its own', () => {
    expect(lib('m.isTheirs(true, null)')).toBe(true);
    expect(lib('m.isTheirs(true, { theirs: true })')).toBe(true);
    expect(lib('m.isTheirs(true, { theirs: false })')).toBe(false);
    // Theirs was stopped since, so the one that starts now is this tool's.
    expect(lib('m.isTheirs(false, { theirs: true })')).toBe(false);
  });

  test('the help lists everybody and every step', () => {
    const run = spawnSync(process.execPath, [path.join(root, 'tools/member/member.mjs')], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    for (const word of ['ann', 'ada', 'tap <target>', 'lose <call>', 'join <who>']) {
      expect(run.stdout).toContain(word);
    }
  });
});
