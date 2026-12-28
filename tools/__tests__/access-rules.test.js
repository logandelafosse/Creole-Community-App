// The page of who can see and do what (docs/security/access-rules.md): what it reads out of the
// database, and which change to it waits for the owner.
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

/** Runs an expression with the module's exports as `m` and the arguments as `a`. */
function run(file, expression, ...args) {
  const code = `import * as m from ${JSON.stringify(path.join(root, file))};
    const a = ${JSON.stringify(args)};
    process.stdout.write(JSON.stringify(${expression}));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const checks = (body, known = ['moderation.require', 'identity.has_role', 'groups.can_post']) =>
  run('tools/db/access-rules.mjs', 'm.checksIn(a[0], new Set(a[1]))', body, known);

describe('what a function checks', () => {
  test('calls that decide, with their fixed words and how often, then refusals', () => {
    const body = `begin
      if auth.uid() is null then raise exception 'kv:unauthenticated'; end if;
      if not identity.has_role(auth.uid(), 'admin') then raise exception 'kv:forbidden'; end if;
      perform moderation.require('act');
    end`;
    expect(checks(body)).toEqual([
      'auth.uid x2',
      "identity.has_role('admin')",
      "moderation.require('act')",
      'kv:forbidden',
      'kv:unauthenticated',
    ]);
  });

  test('a check in a comment or in another name is none', () => {
    const body = `begin -- perform moderation.require('act');
      /* groups.can_post(g) */ perform kernel.emit('x'); return groups.can_post_label(1); end`;
    expect(checks(body)).toEqual([]);
  });

  test('words inside brackets inside the call belong to it, and later ones do not', () => {
    expect(checks("select groups.can_post(coalesce(x, 'a)b'), 'post'), other('c')")).toEqual([
      "groups.can_post('a)b', 'post')",
    ]);
  });
});

const world = {
  relations: [
    { name: 'groups.groups', view: false, rls: true, rights: { authenticated: ['read'] } },
    { name: 'groups.removals', view: false, rls: true, rights: {} },
    { name: 'api.cards', view: true, invoker: true, body: 'select auth.uid()', rights: {} },
  ],
  policies: [
    {
      table: 'groups.groups',
      name: 'groups_visible',
      roles: ['authenticated'],
      cmd: 'SELECT',
      using: 'groups.can_view(id) OR a | b',
    },
  ],
  functions: [
    fn('api.join', 'uuid', "perform moderation.admit('join');", ['authenticated']),
    fn('groups.can_view', 'uuid', 'select true', ['authenticated']),
    fn('moderation.admit', 'text', "raise exception 'kv:forbidden';", []),
    fn('groups.leave', 'uuid', "raise exception 'kv:not_found';", []),
  ],
};
function fn(name, args, body, who) {
  return { name, args, body, who, owner_rights: true, trigger: false };
}
const page = (change = () => {}) => {
  const copy = structuredClone(world);
  change(copy);
  return run('tools/db/access-rules.mjs', 'm.renderRules(a[0])', copy);
};
const lost = (after, before = page()) =>
  run('.agents/scripts/lib/access-page.mjs', 'm.lostRules(a[0], a[1])', before, after);

describe('a change that takes a protection away', () => {
  const find = (list, name) => list.find((one) => one.name === name);

  test.each([
    [
      'a check inside a function',
      (w) => (find(w.functions, 'api.join').body = 'return;'),
      ["api.join no longer has moderation.admit('join')"],
    ],
    [
      "a check's fixed word",
      (w) => (find(w.functions, 'api.join').body = "perform moderation.admit('read');"),
      ["api.join no longer has moderation.admit('join')"],
    ],
    [
      "the only refusal of a function that members can't call",
      (w) => (find(w.functions, 'groups.leave').body = 'return;'),
      ['groups.leave no longer has kv:not_found'],
    ],
    [
      "a function's arguments change, and its check goes",
      (w) => Object.assign(find(w.functions, 'api.join'), { args: 'uuid, text', body: 'return;' }),
      ["api.join no longer has moderation.admit('join')"],
    ],
    [
      'a row rule',
      (w) => (w.policies = []),
      ['Row rules: `groups.groups` `groups_visible` is gone'],
    ],
    [
      'what a row rule says',
      (w) => (w.policies[0].using = 'true'),
      ['Row rules: `groups.groups` `groups_visible` changed'],
    ],
    [
      'row rules switched off',
      (w) => (find(w.relations, 'groups.groups').rls = false),
      ['Tables that visitors or members can reach: `groups.groups` changed'],
    ],
    [
      'more rights on a table',
      (w) => (find(w.relations, 'groups.groups').rights.authenticated = ['read', 'change']),
      ['Tables that visitors or members can reach: `groups.groups` changed'],
    ],
    [
      'a table that nobody could reach',
      (w) => (find(w.relations, 'groups.removals').rights = { authenticated: ['read'] }),
      ["Tables that nobody but the database's own functions can reach: `groups.removals` is gone"],
    ],
    [
      "a view that answered with the caller's rights",
      (w) => (find(w.relations, 'api.cards').invoker = false),
      ['Views: `api.cards` changed'],
    ],
  ])('%s', (_, change, expected) => {
    expect(lost(page(change))).toEqual(expected);
  });

  test('the whole page', () => {
    expect(lost('').length).toBeGreaterThan(5);
  });
});

describe('a change that takes nothing away', () => {
  const find = (list, name) => list.find((one) => one.name === name);

  test.each([
    ['nothing', () => {}],
    ['a new function', (w) => w.functions.push(fn('api.leave', 'uuid', '', ['authenticated']))],
    ['one more check', (w) => (find(w.functions, 'api.join').body += "'kv:conflict'")],
    ['a function that is gone', (w) => w.functions.shift()],
    ['a table that is gone', (w) => w.relations.splice(1, 1)],
    [
      'other arguments with the same checks',
      (w) => (find(w.functions, 'api.join').args = 'uuid, text'),
    ],
    [
      'a new table',
      (w) => w.relations.push({ name: 'groups.notes', view: false, rls: true, rights: {} }),
    ],
  ])('%s', (_, change) => {
    expect(lost(page(change))).toEqual([]);
  });

  test('the first version of the page', () => {
    expect(lost(page(), '')).toEqual([]);
  });
});

describe('the pull request that changes the page', () => {
  const FILE = 'docs/security/access-rules.md';
  let dir;
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const commit = (text) => {
    if (text === undefined) fs.rmSync(path.join(dir, FILE));
    else fs.writeFileSync(path.join(dir, FILE), text);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'x');
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-rules-'));
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(dir, 'docs/security'), { recursive: true });
    commit(page());
    git('checkout', '-qb', 'work');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const kinds = () => {
    const code = `import { changedLines } from ${JSON.stringify(path.join(root, '.agents/scripts/lib/stack.mjs'))};
      import { ownerKinds } from ${JSON.stringify(path.join(root, '.agents/scripts/lib/owner-review.mjs'))};
      process.stdout.write(JSON.stringify(ownerKinds({ files: changedLines('main') })));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir,
      encoding: 'utf8',
    });
    if (res.status !== 0) throw new Error(res.stderr);
    return JSON.parse(res.stdout).map((k) => k.kind);
  };

  test('waits when a check is gone from a function', () => {
    commit(page((w) => (w.functions[0].body = 'return;')));
    expect(kinds()).toEqual(['who can see or do what']);
  });

  test('waits when the page is gone, or moved', () => {
    commit(undefined);
    expect(kinds()).toEqual(['who can see or do what']);
    fs.writeFileSync(path.join(dir, 'docs/other.md'), page());
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'y');
    expect(kinds()).toEqual(['who can see or do what']);
  });

  test("doesn't wait when the page only gains lines", () => {
    commit(page((w) => w.functions.push(fn('api.leave', 'uuid', '', ['authenticated']))));
    expect(kinds()).toEqual([]);
  });
});

test("CI's database job compares the page with the migrations before any test changes something", () => {
  const script = fs.readFileSync(path.join(root, 'scripts/db/test-local.sh'), 'utf8');
  const at = script.indexOf('node tools/db/access-rules.mjs "$URL" --check');
  expect(at).toBeGreaterThan(script.indexOf('invariant_exemptions.sql'));
  expect(at).toBeLessThan(script.indexOf('_helpers.sql'));
});
