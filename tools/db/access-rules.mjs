// Writes docs/security/access-rules.md: who can see and do what, read from the database itself.
// types-gen.mjs writes it here (`npm run types:gen`), and CI's db job compares it with a database
// made from the migrations, so a change to an access rule always shows on that page.
//   node tools/db/access-rules.mjs <connection-url>          # print the page
//   node tools/db/access-rules.mjs <connection-url> --check  # fail when the committed page differs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { ACCESS_PAGE } from '../../.agents/scripts/lib/access-page.mjs';
import { plainSql } from '../../.agents/scripts/lib/owner-review.mjs';

export const RULES_FILE = ACCESS_PAGE;

// Everything Postgres and Supabase bring is left out, except the app's own row rules on their tables.
const QUERY = String.raw`
with app as (
  select oid, nspname from pg_namespace n
  where nspname !~ '^(pg_|_)' and nspname not in (
    'information_schema', 'tests', 'extensions', 'auth', 'storage', 'realtime', 'graphql',
    'graphql_public', 'vault', 'net', 'cron', 'pgsodium', 'pgsodium_masks', 'supabase_functions',
    'supabase_migrations', 'pgbouncer', 'pgtle')
  and not exists (select from pg_depend d
    where d.classid = 'pg_namespace'::regclass and d.objid = n.oid and d.deptype = 'e')
),
who (role) as (values ('anon'), ('authenticated'), ('service_role'))
select jsonb_build_object(
  'relations', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', a.nspname || '.' || c.relname,
      'view', c.relkind in ('v', 'm'),
      'invoker', coalesce(c.reloptions::text ~ 'security_invoker=(true|on)', false),
      'rls', c.relrowsecurity,
      'body', case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid) end,
      'rights', (
        select coalesce(jsonb_object_agg(w.role, r.rights), '{}')
        from who w, lateral (
          select jsonb_agg(p.word order by p.n) as rights
          from (values (1, 'select', 'read'), (2, 'insert', 'add'), (3, 'update', 'change'),
                       (4, 'delete', 'delete')) p (n, priv, word)
          where has_schema_privilege(w.role, a.oid, 'usage') and (
            has_table_privilege(w.role, c.oid, p.priv)
            or (p.priv <> 'delete' and has_any_column_privilege(w.role, c.oid, p.priv)))
        ) r where r.rights is not null)
    )), '[]')
    from pg_class c join app a on a.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm', 'f')),
  'policies', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', schemaname || '.' || tablename, 'name', policyname, 'roles', roles,
      'limits', permissive = 'RESTRICTIVE', 'cmd', cmd, 'using', qual, 'check', with_check)), '[]')
    from pg_policies
    where schemaname in (select nspname from app) or schemaname in ('storage', 'realtime')),
  'triggers', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', c.relnamespace::regnamespace || '.' || c.relname, 'name', t.tgname,
      'function', p.pronamespace::regnamespace || '.' || p.proname, 'body', p.prosrc,
      'def', pg_get_triggerdef(t.oid), 'on', t.tgenabled in ('O', 'A'))), '[]')
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal and p.pronamespace in (select oid from app)),
  'functions', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', a.nspname || '.' || p.proname,
      'args', (select coalesce(string_agg(format_type(t.t, null), ', ' order by t.n), '')
               from unnest(p.proargtypes) with ordinality t (t, n)),
      'owner_rights', p.prosecdef,
      'body', coalesce(p.prosrc, '') || coalesce(pg_get_function_sqlbody(p.oid), ''),
      'who', (select coalesce(jsonb_agg(w.role), '[]') from who w
              where has_function_privilege(w.role, p.oid, 'execute')
                and has_schema_privilege(w.role, a.oid, 'usage'))
    )), '[]')
    from pg_proc p join app a on a.oid = p.pronamespace
    where not exists (select from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'))
)`;

/** What the database says, as the query above returns it. */
export function readRules(url) {
  const args = [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', QUERY];
  return JSON.parse(execFileSync('psql', args, { encoding: 'utf8', maxBuffer: 1 << 28 }));
}

// Functions that say who is asking, or whether they may, by their names.
const DECIDES =
  /^(me|me_for_safety|actor_of|require|refusal|hides|follows|join|admit|visible_to|check_seen|rules_accepted|member_group_ids|((can|may|require|sees|is|has|was|check)_\w+)|\w*(visible|hidden|blocked|block_between|authority|participation|participate|_role|staff|admin|open_to)\w*)$/;

/** The functions worth naming in another one: those that decide, and those that can refuse. */
export function asking(functions) {
  const refuses = (body) =>
    [...plainSql(body).matchAll(/'kv:([a-z_%]+)/g)].some(([, code]) => code !== 'invalid');
  return new Set(
    functions
      .filter((f) => DECIDES.test(f.name.split('.')[1]) || refuses(f.body))
      .map((f) => f.name),
  );
}

/**
 * What a piece of SQL asks before it answers: the calls to `known` functions (asking, above), with
 * any fixed words in them, and the refusals it can give. Each with how often it stands there.
 */
export function checksIn(body, known) {
  const text = plainSql(body);
  const found = [];
  for (const m of text.matchAll(/\b([a-z_]+)\.([a-z_0-9]+)\s*\(/g)) {
    const name = `${m[1]}.${m[2]}`;
    const asks = name === 'auth.uid' || known.has(name);
    if (!asks) continue;
    // The words in the call's own brackets, such as the 'admin' in has_role(me, 'admin').
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (let quoted = false; end < text.length; end += 1) {
      if (text[end] === "'") quoted = !quoted;
      else if (!quoted && text[end] === '(') depth += 1;
      else if (!quoted && text[end] === ')' && (depth -= 1) === 0) break;
    }
    const words = text.slice(m.index + m[0].length, end).match(/'(?:[^']|'')*'/g) ?? [];
    found.push(words.length ? `${name}(${words.join(', ')})` : name);
  }
  for (const [, code] of text.matchAll(/'(kv:[a-z_%]+)/g)) found.push(code);
  const count = new Map();
  for (const one of found) count.set(one, (count.get(one) ?? 0) + 1);
  return [...count]
    .sort(([a], [b]) => a.startsWith('kv:') - b.startsWith('kv:') || (a < b ? -1 : 1))
    .map(([one, times]) => (times > 1 ? `${one} x${times}` : one));
}

const PEOPLE = { anon: 'visitors', authenticated: 'members', service_role: 'the server' };
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.args < b.args ? -1 : 1);
const flat = (text) => text.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
const code = (text) => `\`${flat(text)}\``;
const table = (head, rows) =>
  rows.length
    ? [`| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`]
        .concat(rows.map((row) => `| ${row.join(' | ')} |`))
        .join('\n')
    : 'None.';

/** The page. One line for each rule, so that a change to a rule is a changed line. */
export function renderRules({ relations, policies, triggers, functions }) {
  const known = asking(functions);
  const label = (f) => code(`${f.name}(${f.args})`);
  const rights = (r, role) => r.rights[role]?.join(', ') ?? 'nothing';
  const checks = (body) => checksIn(body, known).map(code).join(', ') || 'none';
  const people = (roles) => roles.map((role) => PEOPLE[role] ?? role).join(' and ');
  const api = functions.filter((f) => f.name.startsWith('api.')).sort(byName);
  const callable = (role) => api.filter((f) => f.who.includes(role));
  const tables = relations.filter((r) => !r.view).sort(byName);
  const views = relations.filter((r) => r.view).sort(byName);
  const reachable = (r) => r.rights.anon || r.rights.authenticated;
  const shut = tables.filter((r) => !reachable(r));
  const inside = [...functions].sort(byName);
  const inner = functions
    .filter(
      (f) =>
        !f.name.startsWith('api.') && (f.who.includes('anon') || f.who.includes('authenticated')),
    )
    .sort(byName);
  return `# Who can see and do what

Written from the database by \`npm run types:gen\`. Don't edit it. CI fails when it doesn't match the migrations, and a pull request that takes a protection away here waits for the owner ([Changes that wait for the owner](../agents/owner-review.md)).

**Visitors** haven't signed in. **Members** have, whatever the state of their account: the checks inside each function decide about suspended members, moderators and admins. **The server** is the app's own functions.

Photos in the \`media\` storage bucket are open to anyone who has their address ([Data and security](../data-and-security.md)). The row rules here don't cover that.

## What visitors can call

${table(
  ['Function', 'Runs with'],
  callable('anon').map((f) => [
    label(f),
    f.owner_rights ? "the owner's rights" : "the caller's rights",
  ]),
)}

## What members can call

${table(
  ['Function', 'Runs with'],
  callable('authenticated').map((f) => [
    label(f),
    f.owner_rights ? "the owner's rights" : "the caller's rights",
  ]),
)}

## What only the server can call

${table(
  ['Function'],
  api.filter((f) => f.who.length === 1 && f.who[0] === 'service_role').map((f) => [label(f)]),
)}

## Views

A view that answers with the caller's rights shows only the rows that the row rules below allow.

${table(
  ['View', 'Visitors can', 'Members can', 'Answers with', 'Checks inside'],
  views.map((v) => [
    code(v.name),
    rights(v, 'anon'),
    rights(v, 'authenticated'),
    v.invoker ? "the caller's rights" : "**the owner's rights**",
    checks(v.body),
  ]),
)}

## Tables that visitors or members can reach

Only through the app's own views and functions: the API doesn't offer these tables.

${table(
  ['Table', 'Visitors can', 'Members can', 'Row rules'],
  tables
    .filter(reachable)
    .map((t) => [
      code(t.name),
      rights(t, 'anon'),
      rights(t, 'authenticated'),
      t.rls ? 'on' : '**off**',
    ]),
)}

## Row rules

${table(
  ['Table', 'Rule', 'For', 'To', 'Which rows', 'What they may write'],
  [...policies]
    .sort((a, b) => (a.table + ' ' + a.name < b.table + ' ' + b.name ? -1 : 1))
    .map((p) => [
      code(p.table),
      code(p.name) + (p.limits ? ' (narrows the others)' : ''),
      people(p.roles),
      p.cmd.toLowerCase(),
      p.using ? code(p.using) : '',
      p.check ? code(p.check) : '',
    ]),
)}

## Tables that neither visitors nor members can reach

${table(
  ['Table', 'Row rules'],
  shut.map((t) => [code(t.name), t.rls ? 'on' : '**off**']),
)}

## Triggers

These run by themselves when a row changes. Some of them refuse a change that would break a rule. The last column changes when the code that runs does.

${table(
  ['Table', 'Trigger', 'When it runs', 'State', 'Code'],
  [...triggers]
    .sort((a, b) => (a.table + ' ' + a.name < b.table + ' ' + b.name ? -1 : 1))
    .map((t) => [
      code(t.table),
      code(t.name),
      code(t.def.replace(/^CREATE (CONSTRAINT )?TRIGGER \S+ /, '')),
      t.on ? 'on' : '**off**',
      code(
        createHash('sha256')
          .update(flat(plainSql(t.body)))
          .digest('hex')
          .slice(0, 8),
      ),
    ]),
)}

## Functions behind the API that members' own rights can run

The row rules and views need most of these, and the rest are older. The API doesn't offer them.

${table(
  ['Function', 'Who'],
  inner.map((f) => [label(f), people(f.who.filter((w) => w !== 'service_role'))]),
)}

## The checks inside each function

Each call to a function that says who is asking, or that can refuse, with the fixed words in it, and each refusal the function itself can give (\`kv:%\` when another function chose which). A function with no check of its own says "none": the functions that call it, or that it calls, ask instead. This can't tell whether a check is still used the right way: the tests do that.

${table(
  ['Function', 'Checks and refusals'],
  inside.map((f) => [label(f), checks(f.body)]),
)}
`;
}

/** Whether the committed page matches; says what to do when it doesn't. */
function check(page) {
  const old = existsSync(RULES_FILE) ? readFileSync(RULES_FILE, 'utf8') : '';
  if (old === page) {
    console.log(`${RULES_FILE} matches the database.`);
    return;
  }
  const before = new Set(old.split('\n'));
  const after = new Set(page.split('\n'));
  for (const line of before) if (!after.has(line)) console.error(`- ${line}`);
  for (const line of after) if (!before.has(line)) console.error(`+ ${line}`);
  console.error(
    `::error file=${RULES_FILE}::Who can see or do what changed, and the page doesn't say so. Run npm run types:gen and commit ${RULES_FILE}.`,
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: node tools/db/access-rules.mjs <connection-url> [--check]');
    process.exit(2);
  }
  const page = renderRules(readRules(url));
  if (process.argv.includes('--check')) check(page);
  else process.stdout.write(page);
}
