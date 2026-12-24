// The checks added from the Dec 2026 review of agent toil: refusal coverage,
// query-plan coverage, Kouri-Vini and French words in tests, and types:pull.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

function call(file, fn, ...args) {
  const mod = path.join(root, file);
  const code = `import * as m from ${JSON.stringify(mod)};
    const out = m[${JSON.stringify(fn)}](...${JSON.stringify(args)});
    process.stdout.write(JSON.stringify(out === undefined ? null : out));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const migration = `
create function groups.leave(account uuid, "group" uuid) returns void language plpgsql as $$
begin
  if x then raise exception 'kv:owner_must_hand_over'; end if;
  if y then raise exception 'kv:not_found'; end if;
end $$;
create function api.leave("group" uuid) returns void language plpgsql as $$
begin
  if auth.uid() is null then raise exception 'kv:unauthenticated'; end if;
  perform groups.leave(auth.uid(), leave."group");
end $$;
create function api.list_things(cursor text default null) returns table (id uuid)
language sql as $$ select 1 $$;
create function api.get_thing(id uuid) returns table (id uuid) language sql as $$ select 1 $$;
`;

describe('refusal coverage', () => {
  const gaps = (tests) =>
    call(
      'tools/db/check-refusals.mjs',
      'refusalGaps',
      call('tools/db/check-refusals.mjs', 'functionBodies', [migration]),
      tests,
    );

  test('the api function carries its module function codes, without unauthenticated', () => {
    expect(gaps([])).toEqual([
      { fn: 'api.leave', code: 'not_found' },
      { fn: 'api.leave', code: 'owner_must_hand_over' },
    ]);
  });

  test('a test file that names the function and the code covers it', () => {
    const t = "select is(pg_temp.call(:'a', 'leave', :'g'), 'kv:owner_must_hand_over', 'x');";
    expect(gaps([t])).toEqual([{ fn: 'api.leave', code: 'not_found' }]);
    // The code alone, in a file about something else, does not count.
    expect(gaps(["select 'kv:not_found' from api.follow(x)"])).toHaveLength(2);
  });

  test('compare finds new gaps and baseline rows that are now covered', () => {
    const now = [{ fn: 'api.a', code: 'x' }];
    const base = [{ fn: 'api.b', code: 'y' }];
    expect(call('tools/db/check-refusals.mjs', 'compare', now, base)).toEqual({
      added: now,
      covered: base,
    });
  });
});

describe('query-plan coverage', () => {
  test('a paged list needs a call in a plan test', () => {
    const lists = call('tools/db/check-plan-coverage.mjs', 'pagedLists', [migration]);
    expect(lists).toEqual(['list_things']);
    expect(
      call('tools/db/check-plan-coverage.mjs', 'uncovered', lists, ['-- list_things']),
    ).toEqual(['list_things']);
    expect(
      call('tools/db/check-plan-coverage.mjs', 'uncovered', lists, ['select api.list_things()']),
    ).toEqual([]);
  });
});

describe('Kouri-Vini and French words in tests', () => {
  const kv = (fn, ...args) => call('scripts/check-kv-text.mjs', fn, ...args);
  // Made-up words, with accents written as escapes: this file is scanned too
  // (invariant 5), and the scanner reads the source text.
  const zeq = 'z\u00e9q';
  const plox = 'pl\u00f2x';

  test('flags accented words, not English', () => {
    expect(kv('flaggedWords', `insert into groups values ('Z\u00e9q Pl\u00f2x')`)).toEqual([
      plox,
      zeq,
    ]);
    expect(kv('flaggedWords', "it('posts a comment with a photo')")).toEqual([]);
  });

  test('flags each listed greeting', () => {
    const code = `import { MARKERS, flaggedWords } from ${JSON.stringify(
      path.join(root, 'scripts/check-kv-text.mjs'),
    )};
      const words = [...MARKERS];
      process.stdout.write(String(words.length > 0 && words.every((w) => flaggedWords("'" + w + "'").includes(w))));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(res.stdout).toBe('true');
  });

  test('scans tests, seeds and fixtures only', () => {
    expect(kv('isScanned', 'supabase/tests/055_content_posts.test.sql')).toBe(true);
    expect(kv('isScanned', 'packages/content/src/__tests__/posts.test.ts')).toBe(true);
    expect(kv('isScanned', 'supabase/seed.sql')).toBe(true);
    expect(kv('isScanned', 'docs/design/README.md')).toBe(false);
    expect(kv('isScanned', 'packages/catalogs/en.json')).toBe(false);
  });

  test('allowed names pass; baseline words pass only in their file', () => {
    const files = {
      'supabase/tests/a.test.sql': `'Nouz\u00f2t' '${zeq}'`,
      'supabase/tests/b.test.sql': `'${zeq}'`,
    };
    const problems = kv(
      'kvTextProblems',
      files,
      { 'nouz\u00f2t': 'app name' },
      { 'supabase/tests/a.test.sql': [zeq], 'supabase/tests/c.test.sql': [plox] },
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(`b.test.sql: "${zeq}"`);
    expect(problems[1]).toContain(`"${plox}" is gone from supabase/tests/c.test.sql`);
  });

  test('the repo passes', () => {
    expect(kv('checkKvText', root)).toEqual([]);
  });
});

describe('types:pull', () => {
  test('reads owner/repo from https and ssh remotes', () => {
    const r = (u) => call('tools/db/types-pull.mjs', 'repoFromRemote', u);
    expect(r('https://github.com/logandelafosse/Creole-Community-App.git')).toBe(
      'logandelafosse/Creole-Community-App',
    );
    expect(r('git@github.com:a/b.git')).toBe('a/b');
    expect(r('https://example.com/a/b')).toBeNull();
  });

  test('picks the newest unexpired database-types artifact', () => {
    const picked = call('tools/db/types-pull.mjs', 'pickArtifact', [
      { id: 1, name: 'database-types', created_at: '2026-12-20T00:00:00Z' },
      { id: 2, name: 'ui-screenshots', created_at: '2026-12-22T00:00:00Z' },
      { id: 3, name: 'database-types', created_at: '2026-12-21T00:00:00Z' },
      { id: 4, name: 'database-types', created_at: '2026-12-22T00:00:00Z', expired: true },
    ]);
    expect(picked.id).toBe(3);
  });
});

describe('types:gen', () => {
  const file = 'tools/db/types-gen.mjs';

  test('uses the CLI version the workflow pins', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    expect(call(file, 'cliVersion', workflow)).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('asks a local server for no TLS, and keeps a mode that is already set', () => {
    const url = 'postgresql://postgres@127.0.0.1:54329/kv_types';
    expect(call(file, 'plainUrl', url)).toBe(`${url}?sslmode=disable`);
    expect(call(file, 'plainUrl', `${url}?sslmode=require`)).toBe(`${url}?sslmode=require`);
  });
});
