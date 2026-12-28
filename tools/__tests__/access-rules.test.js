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

const checks = (body) =>
  run('tools/db/access-rules.mjs', 'm.checksIn(a[0], new Set(a[1]))', body, [
    'moderation.require',
    'identity.has_role',
    'groups.can_post',
  ]);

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

test('a refusal that another function chose', () => {
  expect(checks("raise exception 'kv:%', problem")).toEqual(['kv:%']);
});

test('the functions that count as checks: by their name, or because they can refuse', () => {
  const functions = [
    { name: 'groups.can_post', body: 'select true' },
    { name: 'events.managed', body: "raise exception 'kv:not_found'" },
    { name: 'events.checked_time', body: "raise exception 'kv:invalid'" },
    { name: 'kernel.emit', body: "-- 'kv:forbidden'\ninsert into x values (1)" },
  ];
  expect(run('tools/db/access-rules.mjs', '[...m.asking(a[0])]', functions)).toEqual([
    'groups.can_post',
    'events.managed',
  ]);
});

const DEF = 'CREATE TRIGGER keep BEFORE DELETE ON x FOR EACH ROW EXECUTE FUNCTION y()';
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
  triggers: [
    { table: 'groups.groups', name: 'keep', def: DEF, body: 'return new;', on: true },
    { table: 'groups.removals', name: 'keep', def: DEF, body: 'return new;', on: true },
    { table: 'auth.users', name: 'keep', def: DEF, body: 'return new;', on: true },
  ],
  functions: [
    fn('api.join', 'uuid', "perform moderation.admit('join');", ['authenticated']),
    fn('groups.can_view', 'uuid', 'select true', ['authenticated']),
    fn('moderation.admit', 'text', "raise exception 'kv:forbidden';", []),
    fn('groups.leave', 'uuid', "raise exception 'kv:not_found';", []),
    fn('groups.kept', '', "raise exception 'kv:append_only';", []),
    fn('api.purge', 'uuid', "raise exception 'kv:not_found';", ['service_role']),
  ],
};
function fn(name, args, body, who) {
  return { name, args, body, who, owner_rights: true };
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
      ['Tables that neither visitors nor members can reach: `groups.removals` changed'],
    ],
    [
      "a view that answered with the caller's rights",
      (w) => (find(w.relations, 'api.cards').invoker = false),
      ['Views: `api.cards` changed'],
    ],
    [
      'members can call what only the server could',
      (w) => (find(w.functions, 'api.purge').who = ['authenticated']),
      ['api.purge: members can call it now'],
    ],
    [
      'visitors can call what only members could',
      (w) => (find(w.functions, 'api.join').who = ['authenticated', 'anon']),
      ['api.join: visitors can call it now'],
    ],
    [
      'a new function that members can call and that checks nothing',
      (w) => w.functions.push(fn('api.leave', 'uuid', '', ['authenticated'])),
      ['api.leave is new, members can call it, and it checks nothing'],
    ],
    [
      'another name, without the check',
      (w) => Object.assign(find(w.functions, 'groups.leave'), { name: 'groups.go', body: '' }),
      ['groups.leave is gone, and no new function has all its checks'],
    ],
    [
      'what a trigger refuses',
      (w) => (find(w.functions, 'groups.kept').body = 'return new;'),
      ['groups.kept no longer has kv:append_only'],
    ],
    [
      'a trigger that is off',
      (w) => (w.triggers[0].on = false),
      ['Triggers: `groups.groups` `keep` changed'],
    ],
    [
      'a trigger that is gone',
      (w) => w.triggers.splice(1, 2),
      ['Triggers: `auth.users` `keep` is gone', 'Triggers: `groups.removals` `keep` is gone'],
    ],
    [
      'when a trigger runs',
      (w) => (w.triggers[0].def = DEF.replace('FOR EACH ROW', 'FOR EACH ROW WHEN (false)')),
      ['Triggers: `groups.groups` `keep` changed'],
    ],
    [
      'the code that a trigger runs',
      (w) => (w.triggers[0].body = 'return old;'),
      ['Triggers: `groups.groups` `keep` changed'],
    ],
    [
      'the same name with other arguments, and no check',
      (w) => w.functions.push(fn('api.join', 'uuid, text', '', ['authenticated'])),
      ['api.join is new, members can call it, and it checks nothing'],
    ],
    [
      'a check that moved to a new function with the same name',
      (w) => {
        const { body } = find(w.functions, 'api.join');
        find(w.functions, 'api.join').body = 'return;';
        w.functions.push(fn('api.join', 'uuid, text', body, ['authenticated']));
      },
      ["api.join no longer has moderation.admit('join')"],
    ],
    [
      "members' own rights can run an inner function that has other arguments now",
      (w) =>
        Object.assign(find(w.functions, 'groups.leave'), { args: 'text', who: ['authenticated'] }),
      ["groups.leave: members' own rights can run it now"],
    ],
    [
      'a new function that only checks its input',
      (w) => w.functions.push(fn('api.leave', 'uuid', "'kv:invalid'", ['authenticated'])),
      ['api.leave is new, members can call it, and it checks nothing'],
    ],
    [
      "members' own rights can run an inner function",
      (w) => (find(w.functions, 'groups.leave').who = ['authenticated']),
      ["groups.leave: members' own rights can run it now"],
    ],
    [
      'row rules off on a table that nobody reaches',
      (w) => (find(w.relations, 'groups.removals').rls = false),
      ['Tables that neither visitors nor members can reach: `groups.removals` changed'],
    ],
    [
      'one more row rule on a table that was there',
      (w) => w.policies.push({ ...w.policies[0], name: 'all' }),
      ['Row rules: `groups.groups` `all` is new'],
    ],
  ])('%s', (_, change, expected) => {
    expect(lost(page(change))).toEqual(expected);
  });

  test('a part of the page', () => {
    expect(lost(page().replace('## The checks inside', '## Checks inside'))).toEqual([
      'The page\'s part "The checks inside each function" is gone',
    ]);
  });

  test('the whole page', () => {
    expect(lost('').length).toBeGreaterThan(5);
  });
});

describe('a change that takes nothing away', () => {
  const find = (list, name) => list.find((one) => one.name === name);

  test.each([
    ['nothing', () => {}],
    [
      'a new function with a check',
      (w) => w.functions.push(fn('api.leave', 'uuid', "'kv:forbidden'", ['authenticated'])),
    ],
    [
      'a new function for the server',
      (w) => w.functions.push(fn('api.leave', 'uuid', '', ['service_role'])),
    ],
    [
      'another name with the same checks',
      (w) => (find(w.functions, 'groups.leave').name = 'groups.go'),
    ],
    [
      'a function that only the server can call now',
      (w) => (find(w.functions, 'api.join').who = ['service_role']),
    ],
    ['one more check', (w) => (find(w.functions, 'api.join').body += "'kv:conflict'")],
    ['a function that is gone', (w) => w.functions.shift()],
    [
      'a table that is gone, with its trigger',
      (w) => {
        w.relations.splice(1, 1);
        w.triggers.splice(1, 1);
      },
    ],
    [
      'other arguments with the same checks',
      (w) => (find(w.functions, 'api.join').args = 'uuid, text'),
    ],
    [
      'a new table with its row rule',
      (w) => {
        w.relations.push({ name: 'groups.notes', view: false, rls: true, rights: {} });
        w.policies.push({ ...w.policies[0], table: 'groups.notes' });
      },
    ],
  ])('%s', (_, change) => {
    expect(lost(page(change))).toEqual([]);
  });

  test('who is asking, looked up once in place of twice', () => {
    const before = page((w) => (w.functions[0].body += 'auth.uid() auth.uid()'));
    expect(
      lost(
        page((w) => (w.functions[0].body += 'auth.uid()')),
        before,
      ),
    ).toEqual([]);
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
    const found = JSON.parse(res.stdout);
    reasons = found.flatMap((k) => k.because);
    return found.map((k) => k.kind);
  };
  let reasons;

  test('waits when a check is gone from a function', () => {
    commit(page((w) => (w.functions[0].body = 'return;')));
    expect(kinds()).toEqual(['who can see or do what']);
    expect(reasons).toEqual([`${FILE}: api.join no longer has moderation.admit('join')`]);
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
    commit(page((w) => w.functions.push(fn('api.leave', 'uuid', '', ['service_role']))));
    expect(kinds()).toEqual([]);
  });
});

test("CI's database job compares the page with the migrations before any test changes something", () => {
  const script = fs.readFileSync(path.join(root, 'scripts/db/test-local.sh'), 'utf8');
  const at = script.indexOf('node tools/db/access-rules.mjs "$URL" --check');
  expect(at).toBeGreaterThan(script.indexOf('invariant_exemptions.sql'));
  expect(at).toBeLessThan(script.indexOf('_helpers.sql'));
});
