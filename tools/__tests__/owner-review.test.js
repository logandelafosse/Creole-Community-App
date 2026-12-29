const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { ownerBody } = require('../jest/owner-body');

const root = path.resolve(__dirname, '..', '..');
const rules = path.join(root, '.agents/scripts/lib/owner-review.mjs');

function call(fn, ...args) {
  const code = `import * as r from ${JSON.stringify(rules)};
    process.stdout.write(JSON.stringify(r[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

describe('which changes wait', () => {
  const kinds = (file, over) =>
    call('ownerKinds', { files: [{ path: 'docs/a.md', ...file }], ...over }).map((k) => k.kind);
  const migration = (text) => kinds({ path: 'supabase/migrations/0200_x.sql', text });

  test.each([
    'create policy members_read on groups.members for select using (true);',
    'DROP POLICY IF EXISTS "a b" ON groups.members;',
    'alter table groups.members disable row level security;',
    'grant execute on function api.ping() to authenticated, anon;',
    'grant select on groups.members to authenticated;',
    'create or replace function content.visible_to(viewer uuid) returns boolean',
    'create or replace function "content"."visible_to"(viewer uuid) returns boolean',
    'create view content.posts_visible as select 1;',
    'create or replace function moderation.admit(action text) returns void',
    'create or replace function groups.join(g uuid) returns void',
    'create or replace /* why */ function\n  moderation.require(role text) returns void',
    '/*\n-- */ create policy hidden on groups.members using (true);',
    "select '--'; create policy hidden on groups.members using (true);",
    "do $$ begin execute 'create policy hidden on groups.members'; end $$;",
    "create function x.y() returns text as $$it's$$; select 'image/*'; create policy a on b using (true);",
    'create view api.actor_view as select 1;',
    'create view api.actor_view with (security_invoker = false) as select 1;',
    'alter view api.actor_view set (security_invoker = off);',
    "update storage.buckets set public = true where id = 'post-photos';",
    "insert into storage.buckets (id, public) values ('x', true) on conflict (id) do nothing;",
    "update kernel.config set value = '\"open\"' where key = 'identity.signup_mode';",
    "insert into identity.roles (account_id, role) values ('x', 'admin');",
    'grant usage on schema moderation to authenticated;',
    'grant execute on all functions in schema identity to authenticated;',
    'grant service_role to authenticated;',
    'alter role authenticated bypassrls;',
    'alter function content.feed(uuid) owner to supabase_admin;',
    'revoke select on groups.members from authenticated;',
    'drop schema moderation cascade;',
    'create or replace function groups.is_organizer(g uuid) returns boolean',
    'create or replace function identity.suspend(account uuid) returns void',
    'create or replace function messaging.refusal(a uuid, b uuid) returns text',
    'create or replace function graph.any_block_between(a uuid, b uuid) returns boolean',
    'create or replace function identity.advance() returns void',
    'create or replace function moderation.global_authority(a uuid) returns text',
  ])('who can see or do what: %s', (sql) => {
    expect(migration(sql)).toEqual(['who can see or do what']);
  });

  test.each([
    'create or replace function identity.purge_account(account uuid) returns void',
    'create trigger t after insert on auth.users execute function x.y();',
    'create or replace function feedback.purge_account(account uuid) returns void',
    'drop trigger account_guard on identity.accounts;',
    'alter table auth.users disable trigger all;',
    'alter table identity.accounts disable trigger user;',
    'alter table only identity.roles drop constraint roles_role_check;',
    'create or replace function identity.purge_apple_token(account uuid) returns void',
    "delete from kernel.purge_steps where name = 'photos';",
  ])('sign-in and erasing accounts: %s', (sql) => {
    expect(migration(sql)).toEqual(['sign-in and erasing accounts']);
  });

  test.each([
    'create table events.reminders (id uuid primary key);\nalter table events.reminders enable row level security;',
    '-- create policy: not needed here\ncreate index on events.reminders (id);',
    '/* outer /* create policy */ drop policy */ select 1;',
    'create or replace function api.join_group(g uuid) returns void',
    'grant execute on function api.join_group(uuid) to authenticated;',
    'create or replace function events.starts_soon() returns boolean',
    'create view api.event_view with (security_invoker = true) as select 1;',
    'grant execute on function events.starts_soon() to authenticated, service_role;',
    'grant usage on schema ops to service_role;\ngrant select on ops.health to service_role;',
  ])('nobody waits for: %s', (sql) => {
    expect(migration(sql)).toEqual([]);
  });

  test('files', () => {
    expect(kinds({ path: 'supabase/config.toml' })).toEqual(['sign-in and erasing accounts']);
    expect(kinds({ path: 'supabase/functions/_shared/caller.ts' })).toHaveLength(1);
    expect(kinds({ path: 'supabase/functions/delete-account/handler_test.ts' })).toEqual([]);
    const ping = 'supabase/functions/ping/handler.ts';
    expect(kinds({ path: ping, text: "  callers: ['member', 'visitor']," })).toHaveLength(1);
    expect(kinds({ path: ping, text: '  return ok();' })).toEqual([]);
    expect(kinds({ path: 'tools/hosted/run.mjs' })).toEqual(['tools that touch live']);
    expect(kinds({ path: 'apps/mobile/eas.json' })).toEqual(['tools that touch live']);
    expect(kinds({ path: 'docs/run.mjs', from: 'tools/hosted/run.mjs' })).toHaveLength(1);
    expect(kinds({ path: '.github/workflows/hosted.yml' })).toEqual([
      'the merge rules',
      'tools that touch live',
    ]);
    expect(kinds({ path: 'packages/feed/src/Feed.tsx' })).toEqual([]);
  });

  test('every audit fix, and whatever its author or reviewer asks for', () => {
    expect(kinds({}, { branch: 'claude/audit-12-late-notice' })).toHaveLength(1);
    expect(kinds({}, { body: 'Text.\n\nAudit finding: 12' })).toHaveLength(1);
    expect(kinds({}, { body: '**Owner review:** it changes who hears of a report' })).toEqual([
      'asked for: it changes who hears of a report',
    ]);
    for (const line of [
      '**Owner review**: x1',
      '- Owner review: x1',
      '> Owner review: x1',
      '   owner review: x1',
      '- **Owner review:** x1',
      '`Owner review: x1`',
      '1. Owner review: x1',
      '### Owner review: x1',
      '- [ ] Owner review: x1',
      '- [x] Owner review: x1',
      'Owner review: none\nOwner review: x1',
    ]) {
      expect([line, kinds({}, { body: `Text.\n${line}\n` })]).toEqual([line, ['asked for: x1']]);
    }
    // Asked once too often rather than never.
    expect(kinds({}, { body: '**Owner review:**\nIt changes who hears.' })).toHaveLength(1);
    expect(kinds({}, { body: 'Owner review: pending' })).toHaveLength(1);
    expect(kinds({}, { body: '**Audit finding #12**' })).toHaveLength(1);
    for (const body of [
      '<!-- Owner review: x -->',
      'Owner review: none',
      'The owner review check',
    ]) {
      expect(kinds({}, { body })).toEqual([]);
    }
  });
});

test('every step that erases an account waits for the owner', () => {
  const dir = path.join(root, 'supabase/migrations');
  const all = fs.readdirSync(dir).map((file) => fs.readFileSync(path.join(dir, file), 'utf8'));
  const steps = new Set(
    all
      .flatMap((sql) => sql.match(/insert into kernel\.purge_steps[^;]*;/gi) ?? [])
      .flatMap((sql) => sql.match(/\b[a-z]+\.purge\w+/g) ?? []),
  );
  expect(steps.size).toBeGreaterThan(5);
  const files = [...steps].map((name) => ({
    path: 'supabase/migrations/0200_x.sql',
    text: `create or replace function ${name}(account uuid) returns void`,
  }));
  expect(files.filter((file) => !call('ownerKinds', { files: [file] }).length)).toEqual([]);
});

describe('the names of the checks that a workflow makes', () => {
  const problem = (text, file = 'x.yml') =>
    call('workflowProblem', `.github/workflows/${file}`, text);
  const workflow = (jobs, permissions = 'permissions:\n  contents: read') =>
    `name: Extra\non:\n  pull_request:\n${permissions}\n${jobs}\n`;
  const job = (line) => workflow(`jobs:\n  x:\n    ${line}\n    runs-on: ubuntu-latest`);

  test('every workflow of the repo is fine as it is', () => {
    const dir = path.join(root, '.github/workflows');
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect([file, problem(text, file)]).toEqual([file, '']);
      expect([file, problem(text.replaceAll('\n', '\r\n'), file)]).toEqual([file, '']);
    }
  });

  test('plain names are fine, and so is a workflow that is gone', () => {
    expect(problem(job('name: Build and test (Android)  # nightly'))).toBe('');
    expect(problem(job('needs: [a, b]'))).toBe('');
    expect(problem(job('name: Build, test & ship'))).toBe('');
    expect(problem('')).toBe('');
  });

  test.each([
    ['a job', workflow('jobs:\n  owner-review:\n    runs-on: x')],
    ['its name', job('name: owner-review')],
    ['in capitals', job('name: Owner-Review')],
    ['with a comment', job('name: pr-gates # the check')],
    ['in quotes', job("name: 'owner-review'")],
    ['with an escape', job('name: "owner\\x2dreview"')],
    ['from a matrix', job('name: ${{ matrix.n }}')],
    ['on the next line', job('name: >-\n      owner-review')],
    ['under a quoted key', job("'name': owner-review")],
    ['under an odd key', job('? name\n    : owner-review')],
    ['behind an anchor', job('name: &a owner-review')],
    ['behind an anchor, on the next line', job('name: &a\n      owner-review')],
    ['after an odd space', job('\u00A0name: owner-review')],
    ['from an anchor', job('<<: *gate')],
    ['four spaces in', workflow('jobs:\n    x:\n        name: owner-review\n        runs-on: x')],
    ['three spaces in', workflow('jobs:\n   x:\n      name: owner-review\n      runs-on: x')],
    ['six spaces in', workflow('jobs:\n  x:\n      name: owner-review\n      runs-on: x')],
    ['on one line', workflow('jobs:\n  x: {name: owner-review, runs-on: x}')],
    ['all on one line', workflow('jobs: {x: {name: owner-review, runs-on: x}}')],
    ['under quoted jobs', workflow('"jobs":\n  x:\n    name: owner-review')],
    ['under a second jobs', workflow('jobs:\n  x:\n    runs-on: x\njobs:\n  y:\n    runs-on: x')],
    [
      'after quotes that end the jobs early',
      workflow(
        "jobs:\n  x:\n    runs-on: x\n    env:\n      A: '\nz: '\n  owner-review:\n    runs-on: x",
      ),
    ],
    [
      'after brackets that end the jobs early',
      workflow('jobs:\n  x:\n    env: {A: 1,\nz: 2}\n    name: owner-review'),
    ],
    [
      'around a decoy',
      " name: '\njobs:\n  x:\n    runs-on: x\npermissions:\n  contents: read\nz: '\n on: push\n jobs:\n  owner-review:\n   runs-on: x\n",
    ],
    ['after a byte order mark', `\uFEFF${workflow('jobs:\n  x:\n    runs-on: x')}`],
    ['in a second document', workflow('jobs:\n  x:\n    runs-on: x\n---\nname: y')],
    ['after a tab', workflow('jobs:\n  x:\n    name:\towner-review')],
    [
      'after an odd line break',
      workflow('jobs:\n  x:\n    runs-on: x\u2028    name: owner-review'),
    ],
  ])("a gate's name: %s", (_, text) => {
    expect(problem(text)).not.toBe('');
  });

  test.each([
    ['none named', ''],
    ['everything', 'permissions: write-all'],
    ['checks', 'permissions:\n  checks: write'],
    ['statuses', 'permissions:\n  contents: read\n  statuses: write'],
    ['on one line', 'permissions: {checks: write}'],
    ['in quotes', 'permissions:\n  "checks": "write"'],
    ['nothing under it', 'permissions:'],
    ['only inside quotes', 'x: "\npermissions: read-all\nz: "'],
    [
      'inside quotes that seem to close',
      "env: {A: it's, B: \"a'}\npermissions: read-all\nz: {'a\", C: it's}",
    ],
    [
      'inside quotes of one kind that seem to close',
      'env: {A: it"s, B: "a}\npermissions: read-all\nz: {a", C: it"s}',
    ],
    ['inside quotes behind an odd key', 'env:\n  it\'s: "a\'\npermissions: read-all\nz: \\""'],
    ['behind brackets over two lines', 'env: {A: b),\n  B: (c}\npermissions:\n  contents: read'],
    ["only inside a line's quotes", "env:\n  A: '\npermissions: read-all\nz: '"],
  ])('rights that could write any check: %s', (_, permissions) => {
    expect(problem(workflow('jobs:\n  x:\n    runs-on: x', permissions))).not.toBe('');
  });

  test('the same rights in a job, and others that are fine', () => {
    expect(problem(job('permissions:\n      checks: write'))).toContain('checks: write');
    expect(problem(job('permissions:\n      issues: write'))).toBe('');
    expect(problem(job('permissions: {}'))).toBe('');
  });

  test('a gate itself starts only on the event that runs the copy from main', () => {
    const gate = (on) =>
      problem(`name: PR gates\non:\n${on}\njobs:\n  pr-gates:\n`, 'pr-gates.yml');
    expect(gate('  pull_request_target:\n    types: [opened]')).toBe('');
    expect(gate('  pull_request:\n    types: [opened]')).not.toBe('');
    expect(gate('  pull_request_target:\n    types: [opened]\n  pull_request:')).not.toBe('');
    expect(gate("  pull_request_target:\n    types: ['opened\n  x']\n  pull_request:")).not.toBe(
      '',
    );
    const decoy =
      'name: \'\non:\n  pull_request_target:\n    types: [opened]\nz\'\n"on": pull_request\njobs:\n  pr-gates:\n';
    expect(problem(decoy, 'pr-gates.yml')).not.toBe('');
  });
});

describe("the owner's form", () => {
  const problems = (body) => call('ownerTemplateProblems', body);

  test('filled in, it is ready', () => {
    expect(problems(ownerBody)).toEqual([]);
    expect(problems(ownerBody.replaceAll('\n', '\r\n'))).toEqual([]);
  });

  test('as the template comes, every part is missing', () => {
    const template = fs.readFileSync(
      path.join(root, '.github/PULL_REQUEST_TEMPLATE/owner-review.md'),
      'utf8',
    );
    const text = problems(template).join('\n');
    for (const part of [
      '"## Problem statement" is missing or empty',
      '"## End goal" needs a row',
      '"Who can see or do something new:"',
      '"Who loses something:"',
      '"Left out:"',
      '"Turned down, and why:"',
      '"## Sharp edges" needs a row',
      '"To undo it:"',
      '"Reviewer\'s verdict:"',
    ]) {
      expect(text).toContain(part);
    }
  });

  test.each([
    ['a proof', '| Nobody sees the name | Database test 153 |', '| Nobody sees the name | |'],
    ["what's left", '| Nothing known |', '| |'],
    ["what's left, column and all", ' | Nothing known |', ' |'],
    ['the verdict', 'pass. They tried to read the name as a visitor.', ''],
    ['the way back', 'a new migration puts the earlier version back.', '<!-- later -->'],
    ['the problem', 'A hidden profile still shows its name.', ''],
    ['the problem, a line in its place', 'A hidden profile still shows its name.', '---'],
    ['the solution', 'Each read asks whether the person is hidden.', ''],
    ['what was run', '- `npm run pr-ready` passed.', ''],
    ["what's left, a dash in its place", '| Nothing known |', '| - |'],
    ["what's left, a space in its place", '| Nothing known |', '| &nbsp; |'],
    ["what's left, for later", '| Nothing known |', '| TBD |'],
    ['the verdict, for later', 'pass. They tried to read the name as a visitor.', 'pending'],
    ['a verdict that passes', 'pass. They tried to read the name as a visitor.', 'fix first'],
  ])('without %s it is refused', (_, text, instead) => {
    expect(ownerBody).toContain(text);
    expect(problems(ownerBody.replace(text, instead))).toHaveLength(1);
  });
});

describe('the check as GitHub runs it', () => {
  let dir;
  let server;
  let answers;
  const git = (...args) => {
    const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    if (res.status !== 0) throw new Error(res.stderr);
    return res.stdout.trim();
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'x');
  };

  const environment = {
    can_admins_bypass: false,
    deployment_branch_policy: { custom_branch_policies: true },
    protection_rules: [
      {
        type: 'required_reviewers',
        prevent_self_review: false,
        reviewers: [{ type: 'User', reviewer: { login: 'o' } }],
      },
    ],
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-review-'));
    git('init', '-q', '-b', 'main');
    for (const folder of ['.agents/scripts', 'tools/hosted', 'tools/db']) {
      fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
    }
    write('package.json', '{"type":"commonjs"}');
    write('supabase/config.toml', Array.from({ length: 60 }, (_, i) => `a${i} = 1\n`).join(''));
    write('README.md', 'Hello\n');
    commit();
    git('checkout', '-qb', 'change');
    answers = {
      '/repos/o/r/environments/owner-review': environment,
      '/repos/o/r/environments/owner-review/deployment-branch-policies': {
        branch_policies: [{ name: 'main', type: 'branch' }],
      },
      '/repos/o/r/actions/workflows/owner-review.yml/runs': { workflow_runs: [] },
    };
    server = http.createServer((req, res) => {
      const body = answers[req.url.split('?')[0]];
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body ?? {}));
    });
    await new Promise((done) => {
      server.listen(0, '127.0.0.1', done);
    });
  });
  afterEach(async () => {
    await new Promise((done) => {
      server.close(done);
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the script from main on what the branch `change` holds now. */
  async function look(body = ownerBody, user = 'o', over = {}) {
    const head = git('rev-parse', 'change');
    const id = git('rev-parse', 'main') === head ? '' : reviewedChange();
    git('checkout', '-q', 'main');
    const event = path.join(dir, '.git', 'event.json');
    const output = path.join(dir, '.git', 'output');
    fs.writeFileSync(output, '');
    const pr = {
      number: 7,
      body: body.replace('000000000000', id), // As after a review of what is there now.
      user: { login: user },
      created_at: '2026-12-28T17:00:00Z',
      head: { ref: 'change', sha: head },
      base: { sha: git('rev-parse', 'main') },
    };
    // The event can be old, as when a run is started again by hand: only its commit counts.
    fs.writeFileSync(
      event,
      JSON.stringify({ pull_request: { number: 7, body: 'Old.', head: { sha: head } } }),
    );
    answers['/repos/o/r/pulls/7'] = { ...pr, ...over };
    const child = spawn(process.execPath, ['.agents/scripts/owner-review.mjs'], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_REPOSITORY_OWNER: 'o',
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GH_TOKEN: 't',
      },
    });
    let out = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (out += data));
    const status = await new Promise((done) => {
      child.on('close', done);
    });
    git('checkout', '-q', 'change');
    const set = Object.fromEntries(
      fs
        .readFileSync(output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('=')),
    );
    return { status, out, ...set };
  }

  const reviewedChange = () =>
    spawnSync(process.execPath, ['.agents/scripts/reviewed.mjs', '--base', 'main'], {
      cwd: dir,
      encoding: 'utf8',
    }).stdout.match(/\*\* ([0-9a-f]{12})$/m)[1];

  /** An earlier run in which someone answered for this change. */
  function answered({ change, state = 'approved', login = 'o', title = '#7 abc', name } = {}) {
    answers['/repos/o/r/actions/workflows/owner-review.yml/runs'] = {
      workflow_runs: [{ id: 1, display_title: title }],
    };
    answers['/repos/o/r/actions/runs/1/approvals'] = [
      { state, user: { login }, environments: [{ name: 'owner-review' }] },
    ];
    answers['/repos/o/r/actions/runs/1/jobs'] = {
      jobs: [{ name: name ?? `Approved change ${change}`, conclusion: 'success' }],
    };
  }

  const protectedChange = () => {
    write(
      'supabase/config.toml',
      fs.readFileSync(path.join(dir, 'supabase/config.toml'), 'utf8').replace('a30 = 1', 'a30 = 2'),
    );
    commit();
  };

  test('a change on no list passes by itself, whatever its description', async () => {
    write('README.md', 'Hello again\n');
    commit();
    expect(await look('Hello')).toMatchObject({ status: 0, ask: 'false' });
  });

  test('a change on the list is asked about once its description is ready', async () => {
    protectedChange();
    const early = await look(ownerBody.replace('| Nothing known |', '| |'));
    expect([early.status, early.ask, early.out]).toEqual([
      1,
      undefined,
      expect.stringContaining('A row under "## Sharp edges" has an empty cell.'),
    ]);
    expect(await look(ownerBody.replace('000000000000', 'abcdef012345'))).toMatchObject({
      status: 1,
      out: expect.stringContaining("The reviewer's pass is for other code than this."),
    });
    expect(await look()).toMatchObject({ status: 0, ask: 'true' });
    expect(await look('Bumps x.', 'dependabot[bot]')).toMatchObject({ status: 0, ask: 'true' });
  });

  test('without the environment, or with one that lets anybody through, it fails', async () => {
    protectedChange();
    const route = '/repos/o/r/environments/owner-review';
    for (const wrong of [
      undefined,
      { ...environment, protection_rules: [] },
      { ...environment, can_admins_bypass: true },
      { ...environment, can_admins_bypass: undefined },
      { ...environment, deployment_branch_policy: null },
    ]) {
      answers[route] = wrong;
      expect(await look()).toMatchObject({ status: 1 });
    }
  });

  test('new code asks again; bringing the branch up to date does not', async () => {
    protectedChange();
    const { change } = await look();
    answered({ change });
    expect(await look()).toMatchObject({ status: 0, ask: 'false' });

    // Main moves on, in the same file too, far from the change.
    git('checkout', '-q', 'main');
    write('README.md', 'Main moved\n');
    const config = fs.readFileSync(path.join(dir, 'supabase/config.toml'), 'utf8');
    write('supabase/config.toml', `# a new first line\n${config}`);
    commit();
    git('checkout', '-q', 'change');
    git('merge', '-q', '--no-edit', 'main');
    expect(await look()).toMatchObject({ status: 0, ask: 'false', change });

    write('README.md', 'One more thing\n');
    commit();
    expect(await look()).toMatchObject({ status: 0, ask: 'true' });
  });

  test('a run for older code answers nothing', async () => {
    protectedChange();
    const older = await look(ownerBody, 'o', { head: { ref: 'change', sha: '1'.repeat(40) } });
    expect(older).toMatchObject({ status: 1 });
  });

  test("a second check under a gate's name fails", async () => {
    const own = fs.readFileSync(path.join(root, '.github/workflows/owner-review.yml'), 'utf8');
    const job = 'runs-on: ubuntu-latest\n    steps:\n      - run: true\n';
    for (const [file, text] of [
      ['.github/workflows/x.yml', `on: pull_request\njobs:\n  owner-review:\n    ${job}`],
      [
        '.github/workflows/x.yml',
        `on: pull_request\njobs:\n  a:\n    name: 'pr-gates'\n    ${job}`,
      ],
      [
        '.github/workflows/x.yml',
        `on: pull_request\npermissions:\n  contents: read\njobs:\n  reviewed:\n    ${job}`,
      ],
      ['.github/workflows/owner-review.yml', own.replace('on:\n', 'on:\n  pull_request:\n')],
    ]) {
      git('checkout', '-q', '-B', 'change', 'main');
      write(file, text);
      commit();
      expect(await look()).toMatchObject({
        status: 1,
        out: expect.stringContaining('Two checks could end up with one name'),
      });
    }
    // The first line's place is read as it stands.
    git('checkout', '-q', '-B', 'change', 'main');
    write('.github/workflows/x.yml', ' name: x\njobs:\n');
    commit();
    expect(await look()).toMatchObject({
      status: 1,
      out: expect.stringContaining('left edge'),
    });
    git('checkout', '-q', '-B', 'change', 'main');
    write('.github/workflows/owner-review.yml', own.replace('on:\n', 'on:\n  # Why.\n\n'));
    commit();
    expect(await look()).toMatchObject({ status: 0, ask: 'true' });
  });

  test('the same lines changed in another place are another change', async () => {
    const block = Array.from({ length: 12 }, (_, i) => `  same ${i}\n`).join('');
    const file = (visitor, admin) =>
      `visitor:\n${block}  may_read: ${visitor}\n${block}admin:\n${block}  may_read: ${admin}\n${block}`;
    write('supabase/templates/a.txt', file('no', 'no'));
    commit();
    git('branch', '-qf', 'main', 'change');
    write('supabase/templates/a.txt', file('no', 'yes'));
    commit();
    const admin = await look();
    git('checkout', '-q', '-B', 'change', 'main');
    write('supabase/templates/a.txt', file('yes', 'no'));
    commit();
    const visitor = await look();
    expect([admin.ask, visitor.ask]).toEqual(['true', 'true']);
    expect(visitor.change).not.toBe(admin.change);
  });

  test.each([
    ['another person', { login: 'someone' }],
    ['a rejection', { state: 'rejected' }],
    ['another pull request', { title: '#77 abc' }],
    ['another change', { name: `Approved change ${'0'.repeat(32)}` }],
  ])('%s is not his approval', async (_, over) => {
    protectedChange();
    const { change } = await look();
    answered({ change, ...over });
    expect(await look()).toMatchObject({ status: 0, ask: 'true' });
  });
});

test('the required check fails unless nothing had to wait or the owner approved', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/owner-review.yml'), 'utf8');
  const from = workflow.indexOf('run: |') + 'run: |'.length;
  const script = workflow.slice(from, workflow.indexOf('\n\n', from)).replace(/^ {10}/gm, '');
  const passes = (LOOK, ASK) =>
    spawnSync('bash', ['-e', '-c', script], { env: { PATH: process.env.PATH, LOOK, ASK } })
      .status === 0;
  expect(passes('success', 'false')).toBe(true);
  // GitHub starts this one only after he approved.
  expect(passes('success', 'true')).toBe(true);
  for (const [look, ask] of [
    ['success', ''],
    ['failure', ''],
    ['failure', 'false'],
    ['cancelled', ''],
    ['skipped', ''],
  ]) {
    expect([look, ask, passes(look, ask)]).toEqual([look, ask, false]);
  }
  expect(workflow).toContain(
    "environment: ${{ needs.look.outputs.ask == 'true' && 'owner-review' || '' }}",
  );
  expect(workflow).toMatch(/ {2}owner-review:\n {4}needs: look\n {4}if: always\(\)\n/);
});
