// FB14: the owner's feedback scripts (scripts/feedback) and their pure helpers.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// feedback-lib is ESM; run it in a child Node process and return the JSON result.
function lib(fn, ...args) {
  const mod = path.join(root, 'tools/feedback/feedback-lib.mjs');
  const code = `import * as m from ${JSON.stringify(mod)};
    const v = m[${JSON.stringify(fn)}];
    process.stdout.write(JSON.stringify(typeof v === 'function' ? v(...${JSON.stringify(args)}) : v));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const REF = 'abcdefghijklmnopqrst';
const OTHER = 'zzzzzzzzzzzzzzzzzzzz';
const direct = (ref) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;

describe('references', () => {
  it('reads a reference in any case, spaces trimmed', () => {
    expect(lib('normalizeReference', ' 7kq-4m2 ')).toBe('7KQ-4M2');
    expect(lib('normalizeReference', 'ABC-DEF')).toBe('ABC-DEF');
  });

  it('refuses anything outside the reference alphabet or shape', () => {
    for (const bad of ['', 'ABC', 'ABCDEF', 'AB0-DEF', 'ABI-DEF', 'ABC-DEFG', 'ABC_DEF', null]) {
      expect(lib('normalizeReference', bad)).toBeNull();
    }
  });
});

describe('links.mjs and contact.mjs arguments', () => {
  const parse = (...argv) => lib('parseLookupArgs', argv);

  it('reads a reference and an environment', () => {
    expect(parse('--ref', '7KQ-4M2', '--env', 'prod')).toEqual({ ref: '7KQ-4M2', env: 'prod' });
    expect(parse('--env', 'dev', '--ref', '7kq-4m2')).toEqual({ ref: '7KQ-4M2', env: 'dev' });
    // Like scripts/db/bootstrap.mjs: local is a database on this machine.
    expect(parse('--ref', '7KQ-4M2', '--env', 'local')).toEqual({ ref: '7KQ-4M2', env: 'local' });
  });

  it('needs both, once each, and nothing else', () => {
    expect(parse().error).toMatch(/Usage/);
    expect(parse('--ref', '7KQ-4M2').error).toMatch(/--env/);
    expect(parse('--env', 'prod').error).toMatch(/--ref/);
    expect(parse('--ref', 'nope', '--env', 'prod').error).toMatch(/--ref/);
    expect(parse('--ref', '7KQ-4M2', '--env', 'staging').error).toMatch(/--env/);
    expect(parse('--ref', '7KQ-4M2', '--env', 'prod', '--all', 'x').error).toMatch(
      /Unknown argument: --all/,
    );
    expect(parse('--ref', '7KQ-4M2', '--ref', 'ABC-DEF', '--env', 'prod').error).toMatch(/once/);
    expect(parse('--ref').error).toMatch(/--ref/);
  });
});

describe('labels.mjs arguments', () => {
  const parse = (...argv) => lib('parseLabelsArgs', argv);

  it('takes the repo as owner/name, with no default', () => {
    expect(parse('--repo', 'someone/private-repo')).toEqual({
      repo: 'someone/private-repo',
      dryRun: false,
    });
    expect(parse('--repo', 'someone/x.y_z-1', '--dry-run')).toEqual({
      repo: 'someone/x.y_z-1',
      dryRun: true,
    });
    expect(parse().error).toMatch(/--repo/);
    expect(parse('--dry-run').error).toMatch(/--repo/);
  });

  it('refuses a repo that is not owner/name, and unknown arguments', () => {
    for (const bad of ['name-only', 'a/b/c', 'https://github.com/a/b', 'a/', '/b', '-x/y']) {
      expect(parse('--repo', bad).error).toMatch(/--repo/);
    }
    expect(parse('--repo', 'a/b', '--color', 'red').error).toMatch(/Unknown argument: --color/);
  });

  it('reads owner/name from a remote on any host', () => {
    expect(lib('remoteRepo', 'git@github.com:Owner/Code-Repo.git')).toBe('owner/code-repo');
    expect(lib('remoteRepo', 'https://github.com/Owner/Code-Repo/')).toBe('owner/code-repo');
    expect(lib('remoteRepo', 'http://proxy@127.0.0.1:41011/git/Owner/Code-Repo')).toBe(
      'owner/code-repo',
    );
    expect(lib('remoteRepo', 'ssh://git@git.example.org:2222/owner/code-repo.git')).toBe(
      'owner/code-repo',
    );
    expect(lib('remoteRepo', '')).toBeNull();
    expect(lib('remoteRepo', 'nothing')).toBeNull();
  });

  it('refuses any repo a remote points at, whatever the host or case', () => {
    const v = (...urls) =>
      urls.flatMap((u, i) => [`r${i}\t${u} (fetch)`, `r${i}\t${u} (push)`]).join('\n');
    const refusal = (repo, remotes) => lib('codeRepoRefusal', repo, remotes);
    expect(refusal('owner/code-repo', v('git@github.com:Owner/Code-Repo.git'))).toMatch(
      /public code repo/,
    );
    // A proxy remote on another host, and a second remote that isn't origin.
    const proxied = v(
      'https://example.org/someone/else',
      'http://local_proxy@127.0.0.1:41011/git/owner/code-repo',
    );
    expect(refusal('Owner/Code-Repo', proxied)).toMatch(/public code repo/);
    expect(refusal('owner/other', proxied)).toBeNull();
  });

  it('refuses the known public repo even when the remotes say otherwise', () => {
    const remotes = 'origin\thttps://example.org/someone/else (fetch)';
    expect(lib('codeRepoRefusal', lib('PUBLIC_CODE_REPO'), remotes)).toMatch(/public code repo/);
    expect(lib('codeRepoRefusal', lib('PUBLIC_CODE_REPO').toUpperCase(), remotes)).toMatch(
      /public code repo/,
    );
  });

  it('refuses when no remote can be read', () => {
    for (const remotes of ['', null, 'origin\t(fetch)', 'origin\tnot-a-url (fetch)']) {
      expect(lib('codeRepoRefusal', 'owner/other', remotes)).toMatch(/remotes/);
    }
  });

  it('makes one gh label create --force per label, on the given repo only', () => {
    const cmds = lib('labelCommands', 'someone/private-repo');
    const labels = lib('LABELS');
    expect(cmds).toHaveLength(labels.length);
    for (const [i, cmd] of cmds.entries()) {
      expect(cmd.slice(0, 3)).toEqual(['label', 'create', labels[i].name]);
      expect(cmd).toEqual(expect.arrayContaining(['--repo', 'someone/private-repo', '--force']));
      expect(cmd[cmd.indexOf('--color') + 1]).toMatch(/^[0-9A-F]{6}$/);
      expect(cmd[cmd.indexOf('--description') + 1].length).toBeLessThanOrEqual(100);
    }
  });
});

// The labels must match what send-feedback puts on an issue and the app's area codes.
describe('the label list', () => {
  const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

  const itemAreas = quoted(
    /export const AREAS = \[([\s\S]*?)\] as const/.exec(read('packages/feedback/src/item.ts'))[1],
  );
  const handler = read('supabase/functions/send-feedback/handler.ts');
  const handlerAreas = [
    .../export const AREAS = \{([\s\S]*?)\} as const/.exec(handler)[1].matchAll(/^\s*(\w+):/gm),
  ].map((m) => m[1]);
  const kinds = quoted(/export type Kind = ([^;]+);/.exec(handler)[1]);
  const platforms = quoted(/const PLATFORMS = \[([^\]]*)\]/.exec(handler)[1]);
  const issueLabels = /export function issueLabels[\s\S]*?\n\}/.exec(handler)[0];

  /** Every label issueLabels can emit: its fixed strings, and each `prefix:${...}` expanded. */
  function emitted() {
    const sources = { kind: kinds, area: handlerAreas, platform: platforms };
    // Strings that are array items (not the ones it compares with): after `[` or a line start.
    const fixed = [...issueLabels.matchAll(/(?:\[|^\s*)'([^']+)'(?=\s*[,\]])/gm)].map((m) => m[1]);
    const templated = [...issueLabels.matchAll(/`([a-z]+):\$\{[^}]+\}`/g)].map((m) => m[1]);
    expect(templated.filter((p) => !sources[p])).toEqual([]);
    return [...fixed, ...templated.flatMap((p) => sources[p].map((v) => `${p}:${v}`))];
  }

  it('the app, the function and the database know the same area codes', () => {
    expect(itemAreas.length).toBeGreaterThanOrEqual(5);
    expect(handlerAreas).toEqual(itemAreas);
    const sql = read('supabase/migrations/0082_feedback_in_flight.sql');
    const sqlAreas = quoted(/admit_feedback\.area not in \(([\s\S]*?)\)\)/.exec(sql)[1]);
    expect(sqlAreas).toEqual(itemAreas);
  });

  it('is exactly the labels send-feedback emits', () => {
    const names = lib('LABELS').map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...new Set(emitted())].sort());
    expect(names).toEqual(expect.arrayContaining(itemAreas.map((a) => `area:${a}`)));
  });
});

describe('Storage links', () => {
  it('checks the API URL belongs to the same project before sending the key', () => {
    const ok = `https://${REF}.supabase.co`;
    expect(lib('checkApi', 'prod', REF, ok, 'key')).toEqual([]);
    expect(lib('checkApi', 'prod', REF, `${ok}/`, 'key')).toEqual([]);
    expect(lib('checkApi', 'prod', REF, undefined, 'key')[0]).toMatch(/SUPABASE_PROD_URL/);
    expect(lib('checkApi', 'prod', REF, ok, '')[0]).toMatch(/SUPABASE_PROD_SERVICE_ROLE_KEY/);
    expect(lib('checkApi', 'dev', REF, `https://${OTHER}.supabase.co`, 'k')[0]).toMatch(
      /SUPABASE_DEV_URL points at project/,
    );
    expect(lib('checkApi', 'dev', REF, `http://${REF}.supabase.co`, 'k')[0]).toMatch(
      /SUPABASE_DEV_URL/,
    );
    expect(
      lib('checkApi', 'dev', REF, `https://${REF}.supabase.co.evil.example`, 'k'),
    ).toHaveLength(1);
    // Only the default port: a port could reach something other than Supabase's API.
    expect(lib('checkApi', 'dev', REF, `https://${REF}.supabase.co:8443`, 'k')[0]).toMatch(
      /SUPABASE_DEV_URL must be/,
    );
    expect(lib('checkApi', 'dev', REF, `https://${REF}.supabase.co:443`, 'k')).toEqual([]);
    expect(lib('checkApi', 'local', null, 'http://127.0.0.1:54321', 'k')).toEqual([]);
    expect(lib('checkApi', 'local', null, `https://${REF}.supabase.co`, 'k')).toHaveLength(1);
  });

  it('signs the full-size file of each screenshot folder', () => {
    expect(lib('objectKey', 'a1/b2')).toBe('a1/b2/full.jpg');
    expect(
      lib('signRequest', `https://${REF}.supabase.co/`, 'feedback', 'a1/b2', 600, 'sb_secret_x'),
    ).toEqual({
      url: `https://${REF}.supabase.co/storage/v1/object/sign/feedback/a1/b2/full.jpg`,
      headers: { apikey: 'sb_secret_x', 'content-type': 'application/json' },
      body: '{"expiresIn":600}',
    });
    // A legacy service role key (a JWT) also goes as the bearer token, as supabase-js sends it.
    expect(
      lib('signRequest', 'http://127.0.0.1:54321', 'feedback', 'a/b', 60, 'ey.jwt.x').headers,
    ).toEqual({
      apikey: 'ey.jwt.x',
      authorization: 'Bearer ey.jwt.x',
      'content-type': 'application/json',
    });
  });

  it('turns the answer into a link that opens', () => {
    expect(
      lib('signedLink', `https://${REF}.supabase.co`, {
        signedURL: '/object/sign/feedback/a/b/full.jpg?token=t',
      }),
    ).toBe(`https://${REF}.supabase.co/storage/v1/object/sign/feedback/a/b/full.jpg?token=t`);
    expect(lib('signedLink', `https://${REF}.supabase.co`, { error: 'x' })).toBeNull();
    expect(
      lib('signedLink', `https://${REF}.supabase.co`, { signedURL: 'https://evil' }),
    ).toBeNull();
  });

  it('keeps a link between 60 seconds and an hour', () => {
    expect(lib('linkSeconds', 600)).toBe(600);
    expect(lib('linkSeconds', null)).toBe(600);
    expect(lib('linkSeconds', 5)).toBe(60);
    expect(lib('linkSeconds', 99999)).toBe(3600);
  });

  it('never shows the key in an error', () => {
    expect(lib('hideKey', 'bad key sb_secret_abc for x', 'sb_secret_abc')).toBe(
      'bad key *** for x',
    );
    expect(lib('hideKey', 'nothing here', '')).toBe('nothing here');
  });
});

describe('the scripts', () => {
  // gh gets an empty config folder, so it could not reach GitHub even if a script called it.
  const ghConfig = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kv-gh-'));
  const run = (script, args, env = {}) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/feedback', script), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GH_CONFIG_DIR: ghConfig, ...env },
      input: '',
    });

  it('do nothing when imported', () => {
    for (const script of ['links.mjs', 'contact.mjs', 'labels.mjs']) {
      const mod = path.join(root, 'scripts/feedback', script);
      const res = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `await import(${JSON.stringify(mod)});`],
        { encoding: 'utf8', env: { PATH: process.env.PATH } },
      );
      expect([script, res.status, res.stdout, res.stderr]).toEqual([script, 0, '', '']);
    }
  });

  it('print their usage for bad arguments', () => {
    expect(run('links.mjs', ['--env', 'prod']).stderr).toMatch(/--ref/);
    expect(run('contact.mjs', ['--ref', '7KQ-4M2']).stderr).toMatch(/--env/);
    expect(run('labels.mjs', []).stderr).toMatch(/--repo/);
    expect(run('labels.mjs', []).status).toBe(1);
  });

  it('refuse a database URL for another project, without showing its password', () => {
    for (const script of ['links.mjs', 'contact.mjs']) {
      const res = run(script, ['--ref', '7KQ-4M2', '--env', 'dev'], {
        SUPABASE_DEV_REF: REF,
        SUPABASE_DEV_DB_URL: direct(OTHER),
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/points at project/);
      expect(res.stdout + res.stderr).not.toContain('s3cret');
    }
  });

  it("labels.mjs refuses this checkout's own repo, even with --dry-run", () => {
    const remotes = spawnSync('git', ['remote', '-v'], { cwd: root, encoding: 'utf8' }).stdout;
    const own = lib('remoteRepo', remotes.split('\n')[0].split(/\s+/)[1]);
    expect(own).toMatch(/^[^/]+\/[^/]+$/);
    for (const repo of [own, lib('PUBLIC_CODE_REPO')]) {
      const res = run('labels.mjs', ['--dry-run', '--repo', repo]);
      expect([repo, res.status, res.stdout]).toEqual([repo, 1, '']);
      expect(res.stderr).toMatch(/public code repo/);
    }
  });

  it('labels.mjs --dry-run prints the commands and runs none', () => {
    const res = run('labels.mjs', ['--repo', 'someone/private-repo', '--dry-run']);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/gh label create area:messages --repo someone\/private-repo/);
    expect(res.stdout).toMatch(/Dry run/);
  });
});
