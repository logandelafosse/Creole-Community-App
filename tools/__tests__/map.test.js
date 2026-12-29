const fs = require('node:fs');
const path = require('node:path');

const { PAGE, page, readApp, when } = require('../architecture/map');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GUIDE = 'docs/architecture.md';
const WORDS = 'docs/architecture/map.json';
const NEXT = 'supabase/migrations/9999_next.sql';
const SERVICES = 'docs/integrations.md';
const app = readApp(root);
const now = page(app);

const words = (change) => {
  const next = JSON.parse(read(WORDS));
  change(next);
  return JSON.stringify(next);
};
/** What a change adds to the problems, so a gap that is there already fails only the first test. */
const problems = (changes) =>
  readApp(root, changes).problems.filter((problem) => !app.problems.includes(problem));
const drawn = (changes) => {
  expect(problems(changes)).toEqual([]);
  return page(readApp(root, changes));
};
const handler = (callers) => `export const spec = { name: 'ping', callers: ${callers} };`;
const row = (name) => (text) =>
  text.replace('| `ping` |', `| \`${name}\` | Says hello | x |\n| \`ping\` |`);
const LIBRARY = 'packages/library/src/x.ts';
const PING = 'supabase/functions/ping/adapter.ts';

test('docs/architecture/map.md matches the code. If this fails: npm run map', () => {
  expect(app.problems).toEqual([]);
  expect(read(PAGE)).toBe(now);
});

test('Windows line ends change nothing', () => {
  const crlf = [GUIDE, SERVICES, 'supabase/functions/ping/handler.ts'];
  expect(drawn(Object.fromEntries(crlf.map((f) => [f, read(f).replaceAll('\n', '\r\n')])))).toBe(
    now,
  );
});

describe('packages and functions', () => {
  test('a new Edge Function needs words, and then changes the page', () => {
    const added = { 'supabase/functions/greet/handler.ts': handler("['cron']") };
    expect(problems(added)).toEqual([
      'Function greet has no words in the table under "Edge Functions" in docs/architecture.md.',
    ]);
    expect(drawn({ ...added, [GUIDE]: row('greet')(read(GUIDE)) })).toContain(
      '| `greet` | Says hello | a timed job | None |',
    );
  });

  test('a function whose callers cannot be read is refused', () => {
    for (const callers of ['[]', "['everyone']", '[...CALLERS]', 'CALLERS']) {
      expect(problems({ 'supabase/functions/ping/handler.ts': handler(callers) })).toEqual([
        "supabase/functions/ping/handler.ts has to say who may call it, as callers: ['cron', 'service'].",
      ]);
    }
  });

  test('a new package needs words', () => {
    expect(problems({ 'packages/games/src/index.ts': 'export {};' })).toEqual([
      'Package games has no words in the table under "Packages and layers" in docs/architecture.md.',
    ]);
  });

  test('words for something that is gone are refused', () => {
    expect(problems({ [GUIDE]: row('gone')(read(GUIDE)) })).toEqual([
      'the table under "Edge Functions" in docs/architecture.md describes the function gone, which isn\'t there.',
    ]);
  });

  test.each([
    "export { x } from '@kv/actors/native';",
    "import '@kv/actors';",
    "const x = () => import('@kv/actors');",
    "const x = () => require('@kv/actors') as X;",
  ])('an import changes the page: %s', (code) => {
    expect(drawn({ [LIBRARY]: code })).toContain('p_library --> p_actors');
  });

  test('a comment, a text or a test is not an import', () => {
    expect(drawn({ [LIBRARY]: "// from '@kv/actors'\nconst x = \"from '@kv/actors'\";" })).toBe(
      now,
    );
    expect(drawn({ 'packages/library/src/__tests__/x.ts': "import '@kv/actors';" })).toBe(now);
  });

  test.each([
    "client.invoke<Result<X>>('ping', {});",
    "const TO = 'ping';\nclient.invoke(TO, {});",
    'fetch(`${base}/functions/v1/ping`);',
  ])('a call to a function changes the page: %s', (code) => {
    expect(drawn({ [LIBRARY]: code })).toContain('app --> f_ping');
  });

  test('a call to a function that is not there is refused', () => {
    expect(problems({ [LIBRARY]: "client.invoke<T>('gone', {})" })).toEqual([
      expect.stringMatching(
        /^packages\/library calls "gone", and no Edge Function has that name\./,
      ),
    ]);
    expect(problems({ [LIBRARY]: 'fetch(`${base}/functions/v1/gone`)' })).toHaveLength(1);
  });
});

describe('outside services', () => {
  test.each([
    ["fetch('https://api.weather.dev/v1')", 'text'],
    ["new WebSocket('wss://api.weather.dev')", 'a socket'],
    ["const accept = '*/*;q=0.1';\nfetch('https://api.weather.dev')", 'after a text with /*'],
  ])('an address that nobody named is refused: %s', (code) => {
    expect(problems({ [LIBRARY]: code })).toEqual([
      expect.stringMatching(/^packages\/library has the address api\.weather\.dev\. If the app/),
    ]);
  });

  test('an address in shared code counts for each function that imports it', () => {
    const changes = {
      'supabase/functions/_shared/deep/weather.ts': "fetch('https://api.weather.dev')",
      'supabase/functions/_shared/weather.ts': "export * from './deep/weather.ts';",
      [PING]: "const w = await import('../_shared/weather.ts');",
    };
    expect(problems(changes)).toEqual([
      expect.stringMatching(/^ping has the address api\.weather\.dev\./),
    ]);
    const named = words((w) => (w.links['api.weather.dev'] = 'x'));
    expect(drawn({ ...changes, [WORDS]: named })).toBe(now);
  });

  test('a sign adds and removes who uses a service', () => {
    const uses = { [PING]: "import { send } from '../_shared/sentry.ts';" };
    expect(drawn(uses)).toContain('f_ping --> s_Health_alerts');
    expect(drawn({ [LIBRARY]: "import * as N from 'expo-notifications';" })).toMatch(
      /^\| \[Expo\].*`packages\/library`/m,
    );
    const adapter = 'supabase/functions/delete-account/adapter.ts';
    const index = 'supabase/functions/delete-account/index.ts';
    const without = (file) => read(file).replaceAll('../_shared/apple.ts', '../_shared/gone.ts');
    expect(drawn({ [adapter]: without(adapter), [index]: without(index) })).not.toContain(
      'f_delete_account --> s_Apple_sign_in',
    );
  });

  test('a service has to be in both lists, and a sign in the code', () => {
    const table = read(SERVICES).replace(
      '| [Calendars]',
      '| [Weather](#w) | Rain | On |\n| [Calendars]',
    );
    expect(problems({ [SERVICES]: table })).toEqual([
      expect.stringMatching(/^docs\/integrations\.md has the service "Weather"\. Say in/),
    ]);
    const stale = words((w) => {
      w.services.Weather = { signs: ['x'] };
      w.services.GitHub.signs.push('gone.dev');
      w.services.Email.usedBy.push('gone');
      w.links['gone.dev'] = 'x';
    });
    expect(problems({ [WORDS]: stale })).toEqual([
      'docs/architecture/map.json has the service "Weather", which isn\'t in docs/integrations.md.',
      'docs/architecture/map.json: "Email" is used by "gone", which isn\'t there.',
      'docs/architecture/map.json: no code has the link gone.dev.',
      'docs/architecture/map.json: no code has the sign "gone.dev" of "GitHub".',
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
    const gone = { [NEXT]: 'select "cron"."unschedule"(\'kv-ops-prune\');' };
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
    // One that no job runs needs words.
    const other = { [NEXT]: sql.replace('prune_tick', 'greet') };
    expect(problems(other)).toEqual([
      expect.stringMatching(/^Database function ops\.greet has no words in .*map\.json, which has/),
    ]);
    const said = words((w) => (w.database['ops.greet'] = 'each time'));
    expect(drawn({ ...other, [WORDS]: said })).toContain('o_ops_greet --> f_ping');
  });

  test('a post that cannot be read is refused', () => {
    const fn = (body) =>
      `create function ops.greet() returns void language plpgsql as $$ begin ${body} end $$;`;
    for (const sql of [
      "do $$ begin perform net.http_post(url := base || '/ping'); end $$;",
      fn("perform net.http_post(url := base || '/gone');"),
      fn("perform net.http_post(url := 'https://api.weather.dev');"),
    ]) {
      expect(problems({ [NEXT]: sql })).toEqual([
        expect.stringMatching(/calls an address, and this can't read which Edge Function/),
      ]);
    }
    const made = fn("perform net.http_post(url := base || '/ping?x=1');");
    expect(problems({ [NEXT]: made })).toHaveLength(1);
    expect(drawn({ [NEXT]: `${made} drop function ops.greet();` })).toBe(now);
  });

  test('a function without quotes around its body hides nothing after it', () => {
    const sql = `create function ops.sum(a integer) returns integer begin atomic select a; end;
create or replace function kernel.dispatch_tick() returns void as $$ select 1 $$;`;
    expect(drawn({ [NEXT]: sql })).not.toContain('j_kv_dispatch_events --> f_dispatch_events');
  });

  test('a drop takes away only the version it names', () => {
    const body = "as $$ begin perform net.http_post(url := base || '/ping'); end $$;";
    const made = `create function ops.greet(a numeric(3, 1), b text default 'x') returns void ${body}`;
    const other = 'create function ops.other() returns void as $$ select 1 $$;';
    const left = (drop) => problems({ [NEXT]: `${made}\n${other}\n${drop}` }).length;
    expect(left('drop function ops.greet(text);')).toBe(1);
    expect(left('drop function ops.greet(numeric, text);')).toBe(0);
    expect(left('drop function if exists ops.other(), ops.greet(numeric, text) cascade;')).toBe(0);
    expect(left('drop function ops.greet;')).toBe(0);
    const old = 'drop function kernel.dispatch_tick(integer);';
    expect(drawn({ [NEXT]: `${old} revoke all on function net.http_post(text) from x;` })).toBe(
      now,
    );
  });

  test('a job has to run a database function', () => {
    const digits = "select cron.schedule('kv-ops-prune', '* * * * *', 'select ops.prune_90d()');";
    expect(drawn({ [NEXT]: digits })).toContain('`ops.prune_90d` in the database');
    for (const run of ["net.http_post(url := b || ''/ping'')", 'delete from ops.x']) {
      const sql = `select cron.schedule('kv-ops-prune', '* * * * *', '${run}');`;
      expect(problems({ [NEXT]: sql })).toContain(
        "The job kv-ops-prune has to run one database function, as 'select x.y()'.",
      );
    }
  });

  test('a form that cannot be read is refused, not left out', () => {
    for (const sql of [
      "select cron.schedule(job, '* * * * *', 'select 1');",
      'select cron.unschedule(7);',
      "select cron.alter_job(7, '* * * * *');",
      "select cron.schedule_in_database('kv-x', '* * * * *', 'select 1', 'other');",
      "select cron.schedule('kv-x', '* * * * *', command);",
      'delete from cron.job;',
    ]) {
      expect(problems({ [NEXT]: sql })).toEqual([
        expect.stringMatching(/^1 of the migrations' uses of cron can't be read/),
      ]);
    }
  });

  test('a comment is not a statement', () => {
    const sql = "select 1; -- it's cron.schedule(x)\n/* create schema later; */ select 'a -- b';";
    expect(drawn({ [NEXT]: sql })).toBe(now);
  });

  test('a schedule in words', () => {
    expect(when('* * * * *')).toBe('each minute');
    expect(when('*/15 * * * *')).toBe('every 15 minutes');
    expect(when('10 9,21 * * *')).toBe('daily at 09:10 and 21:10 UTC');
    expect(when('0 9 * * 1')).toBe('`0 9 * * 1`');
  });
});

describe('photo buckets', () => {
  const insert = (rows, conflict = 'do nothing', columns = '(id, name, public)') =>
    `insert into storage.buckets ${columns} values ${rows} on conflict (id) ${conflict};`;

  test('every bucket of a migration is on the page, and who can open it', () => {
    expect(now).toContain('Photo bucket `claims`**: private');
    const text = drawn({ [NEXT]: insert("('a', 'a', false), ('b', 'b', true)") });
    expect(text).toContain('Photo bucket `a`**: private');
    expect(text).toContain("Photo bucket `b`**: anyone who has a photo's address");
  });

  test('only a change that takes effect shows', () => {
    const open = "update storage.buckets set public = true where id = 'claims';";
    expect(drawn({ [NEXT]: open })).toContain("Photo bucket `claims`**: anyone who has a photo's");
    expect(drawn({ [NEXT]: insert("('claims', 'claims', true)") })).toBe(now);
    const limit = "update storage.buckets set file_size_limit = 5 where id = 'claims';";
    expect(drawn({ [NEXT]: limit })).toBe(now);
  });

  test('a form that cannot be read is refused', () => {
    for (const sql of [
      insert("('a', 'a', false)", 'do nothing', '(name, id, public)'),
      insert('(new_id, new_name, false)'),
      insert("('a', 'a')", 'do nothing', '(id, name)'),
      insert("('a', 'a', not false)"),
      insert("('a', 'a', false), ('b', b_name, true)"),
      insert("('a', 'a', false), ( 'b', 'b', true)"),
      insert("('a', 'a', false), ('b.b', 'b', x)"),
      'update only storage.buckets set public = true;',
      insert("('claims', 'claims', false)", 'do update set public = true'),
      'update storage.buckets set public = true;',
      "delete from storage.buckets where id = 'claims';",
    ]) {
      expect(problems({ [NEXT]: sql })).toEqual([
        expect.stringMatching(/^A migration \w+ a photo bucket in a way/),
      ]);
    }
  });
});

test('schemas', () => {
  expect(drawn({ [NEXT]: 'create schema "games";' })).toContain('`games`');
  const inBlock = 'do $$ begin if true then create schema games; end if; end $$;';
  expect(drawn({ [NEXT]: inBlock })).toContain('`games`');
  expect(drawn({ [NEXT]: 'drop schema if exists feed cascade;' })).not.toContain(
    '`events`, `feed`,',
  );
  expect(problems({ [NEXT]: 'alter schema feed rename to home;' })).toHaveLength(1);
  expect(problems({ [NEXT]: 'drop schema feed, events;' })).toHaveLength(1);
  expect(problems({ [NEXT]: 'create schema authorization postgres;' })).toHaveLength(1);
  expect(drawn({ [NEXT]: "comment on table x is 'create schema later';" })).toBe(now);
});
