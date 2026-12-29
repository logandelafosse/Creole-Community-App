const fs = require('node:fs');
const path = require('node:path');

const { PAGE, page, readApp, when } = require('../architecture/map');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GUIDE = 'docs/architecture.md';
const WORDS = 'docs/architecture/map.json';
const NEXT = 'supabase/migrations/9999_next.sql';
const now = page(readApp(root));

const words = (change) => {
  const next = JSON.parse(read(WORDS));
  change(next);
  return JSON.stringify(next);
};
const problems = (changes) => readApp(root, changes).problems;
const drawn = (changes) => {
  const app = readApp(root, changes);
  expect(app.problems).toEqual([]);
  return page(app);
};
const handler = (callers) => `export const spec = { name: 'greet', callers: [${callers}] };`;
const FUNCTION_ROW = '| `ping` |';

test('docs/architecture/map.md matches the code. If this fails: npm run map', () => {
  expect(readApp(root).problems).toEqual([]);
  expect(read(PAGE)).toBe(now);
});

describe('a part of the app that is not on the map', () => {
  test('a new Edge Function needs words, and then changes the page', () => {
    const added = { 'supabase/functions/greet/handler.ts': handler("'cron'") };
    expect(problems(added)).toEqual([
      'Function greet has no words in docs/architecture.md, "Edge Functions".',
    ]);
    const guide = read(GUIDE).replace(
      FUNCTION_ROW,
      `| \`greet\` | Says hello | x |\n${FUNCTION_ROW}`,
    );
    const text = drawn({ ...added, [GUIDE]: guide });
    expect(text).toContain('| `greet` | Says hello | a timed job | None |');
    expect(text).not.toBe(now);
  });

  test('a function whose callers cannot be read is refused', () => {
    for (const callers of ['', "'everyone'", '...CALLERS']) {
      expect(problems({ 'supabase/functions/ping/handler.ts': handler(callers) })).toEqual([
        "supabase/functions/ping doesn't say who may call it in a way this can read.",
      ]);
    }
  });

  test('a new package needs words', () => {
    expect(problems({ 'packages/games/src/index.ts': 'export {};' })).toEqual([
      'Package games has no words in docs/architecture.md, "Packages and layers".',
    ]);
  });

  test('a new import between packages changes the page', () => {
    const file = 'packages/library/src/index.ts';
    const text = drawn({ [file]: `${read(file)}\nexport { x } from '@kv/actors/native';` });
    expect(text).toContain('p_library --> p_actors');
    // In a comment or a test it isn't one.
    expect(drawn({ [file]: `${read(file)}\n// from '@kv/actors'` })).toBe(now);
    expect(drawn({ 'packages/library/src/__tests__/x.ts': "from '@kv/actors'" })).toBe(now);
  });

  test('an outside address that nobody named is refused, also through shared code', () => {
    const call = "fetch('https://api.weather.test-company.com/v1')";
    expect(problems({ 'packages/library/src/weather.ts': call })).toEqual([
      'packages/library has the address api.weather.test-company.com. Name its service in docs/architecture/map.json.',
    ]);
    expect(
      problems({
        'supabase/functions/_shared/weather.ts': call,
        'supabase/functions/ping/adapter.ts': "import { w } from '../_shared/weather.ts';",
      }),
    ).toEqual([
      'ping has the address api.weather.test-company.com. Name its service in docs/architecture/map.json.',
    ]);
    expect(problems({ 'supabase/functions/ping/adapter.ts': "'https://ntfy.sh'" })).toEqual([
      'docs/architecture/map.json: "ntfy" doesn\'t say that ping uses it.',
    ]);
  });

  test('a call to a function that is not there is refused', () => {
    expect(problems({ 'packages/library/src/x.ts': "client.invoke<T>('gone', {})" })).toEqual([
      'packages/library calls "gone", and no Edge Function has that name.',
    ]);
  });
});

describe('timed jobs', () => {
  test('a new one needs words', () => {
    const sql = "select cron.schedule('kv-greet', '5 4 * * *', 'select ops.prune_tick()');";
    expect(problems({ [NEXT]: sql })).toEqual([
      'Job kv-greet has no words in docs/architecture/map.json.',
    ]);
    const added = words((w) => (w.jobs['kv-greet'] = 'Says hello'));
    expect(drawn({ [NEXT]: sql, [WORDS]: added })).toContain(
      '| `kv-greet` | daily at 04:05 UTC | Says hello | `ops.prune_tick` in the database |',
    );
  });

  test('a later migration can change one, or take it away', () => {
    const later =
      "select cron.schedule('kv-ops-prune', '*/10 * * * *', $$select ops.prune_tick()$$);";
    expect(drawn({ [NEXT]: later })).toContain('| `kv-ops-prune` | every 10 minutes |');
    const gone = { [NEXT]: "select cron.unschedule('kv-ops-prune');" };
    expect(problems(gone)).toEqual([
      "docs/architecture/map.json describes the job kv-ops-prune, which isn't there.",
    ]);
    const without = words((w) => delete w.jobs['kv-ops-prune']);
    expect(drawn({ ...gone, [WORDS]: without })).not.toContain('kv-ops-prune');
  });

  test('the newest version of what a job runs says which function it calls', () => {
    const sql = `create or replace function ops.prune_tick() returns void language plpgsql as $$
begin perform net.http_post(url := base || '/ping'); end
$$;`;
    expect(drawn({ [NEXT]: sql })).toContain('j_kv_ops_prune --> f_ping');
  });

  test('a form that cannot be read is refused, not left out', () => {
    for (const sql of [
      "select cron.schedule(job, '* * * * *', 'select 1');",
      'select cron.unschedule(7);',
      "select cron.alter_job(7, '* * * * *');",
      "select cron.schedule('kv-x', '* * * * *', command);",
    ]) {
      expect(problems({ [NEXT]: sql })).toEqual([
        expect.stringMatching(/^1 .*cron calls can't be read/),
      ]);
    }
  });

  test('a schedule in words', () => {
    expect(when('* * * * *')).toBe('each minute');
    expect(when('*/15 * * * *')).toBe('every 15 minutes');
    expect(when('10 9,21 * * *')).toBe('daily at 09:10 and 21:10 UTC');
    expect(when('0 9 * * 1')).toBe('`0 9 * * 1`');
  });
});

describe('photo buckets', () => {
  const insert = (row, columns = '(id, name, public)') =>
    `insert into storage.buckets ${columns} values ${row} on conflict (id) do nothing;`;

  test('every bucket of a migration is on the page, and who can open it', () => {
    expect(now).toContain('Photo bucket `claims`**: private');
    const text = drawn({ [NEXT]: insert("('a', 'a', false), ('b', 'b', true)") });
    expect(text).toContain('Photo bucket `a`**: private');
    expect(text).toContain("Photo bucket `b`**: anyone who has a photo's address");
  });

  test('a bucket made public later shows', () => {
    const open = "update storage.buckets set public = true where id = 'claims';";
    expect(drawn({ [NEXT]: open })).toContain("Photo bucket `claims`**: anyone who has a photo's");
  });

  test('a form that cannot be read is refused', () => {
    for (const sql of [
      insert("('a', 'a', false)", '(name, id, public)'),
      insert('(new_id, new_name, false)'),
      'update storage.buckets set public = true;',
      "delete from storage.buckets where id = 'claims';",
    ]) {
      expect(problems({ [NEXT]: sql })).toHaveLength(1);
    }
  });
});

test('words for something that is gone are refused', () => {
  const guide = read(GUIDE).replace(FUNCTION_ROW, `| \`gone\` | x | x |\n${FUNCTION_ROW}`);
  const stale = words((w) => {
    w.services.ntfy.usedBy.push('gone');
    w.services.ntfy.hosts.push('gone.example-host.io');
  });
  expect(problems({ [GUIDE]: guide, [WORDS]: stale })).toEqual([
    'docs/architecture.md, "Edge Functions" describes the function gone, which isn\'t there.',
    'docs/architecture/map.json: "ntfy" is used by "gone", which isn\'t there.',
    'docs/architecture/map.json: no code has the address gone.example-host.io.',
  ]);
});

test('a new schema shows', () => {
  expect(drawn({ [NEXT]: 'create schema games;' })).toContain('`games`');
});
