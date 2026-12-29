const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const rules = path.join(root, '.agents/scripts/lib/pr-rules.mjs');

// The rules are ESM; run them in a child Node process and return the JSON result.
function call(fn, ...args) {
  const code = `import * as r from ${JSON.stringify(rules)};
    const out = r[${JSON.stringify(fn)}](...${JSON.stringify(args)});
    process.stdout.write(JSON.stringify(out === undefined ? null : out));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const tree = [
  'packages/a/src/a.test.ts',
  'apps/mobile/app/+not-found.tsx',
  'supabase/tests/105_sli.test.sql',
  'docs/a.md',
  '.github/CODEOWNERS',
];

const { ownerBody } = require('../jest/owner-body');

const fullBody = [
  '## Why',
  'Because.',
  '## What changed',
  'Things.',
  '## Acceptance',
  '| Done when | Proof |',
  '| --- | --- |',
  '| The list is empty after a block | `packages/a/src/a.test.ts` |',
  '## Scope',
  'This.',
  '## Tradeoffs',
  'None.',
  '## Blast Radius',
  'Small.',
  '## Verification',
  'npm test',
].join('\n');

describe('production line limit', () => {
  const lines = (n, file = 'packages/kernel/src/a.ts') => [{ path: file, added: n, deleted: 0 }];

  test('1,000 lines passes and 1,001 fails', () => {
    expect(call('checkLineLimit', lines(1000)).level).toBe('warn');
    expect(call('checkLineLimit', lines(1001)).level).toBe('error');
  });

  test('warns over 250', () => {
    expect(call('checkLineLimit', lines(250)).level).toBe('ok');
    expect(call('checkLineLimit', lines(251)).level).toBe('warn');
  });

  test('ignores non-production and generated files', () => {
    const files = [
      { path: 'docs/a.md', added: 5000, deleted: 0 },
      { path: 'package-lock.json', added: 5000, deleted: 0 },
      { path: 'packages/kernel/src/database.types.ts', added: 5000, deleted: 0 },
      { path: 'supabase/migrations/1_a.sql', added: 10, deleted: 2 },
    ];
    expect(call('countProductionLines', files)).toBe(12);
  });

  test('the limit is one exported constant', () => {
    const code = `import { PRODUCTION_LINE_LIMIT } from ${JSON.stringify(rules)};
      process.stdout.write(String(PRODUCTION_LINE_LIMIT));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(res.stdout).toBe('1000');
  });
});

describe('template headings', () => {
  test('a full body passes', () => {
    expect(call('checkTemplate', fullBody, tree).level).toBe('ok');
  });

  test('a missing or empty heading fails', () => {
    const level = (body) => call('checkTemplate', body, tree).level;
    expect(level(fullBody.replace('## Tradeoffs\nNone.\n', ''))).toBe('error');
    expect(level(fullBody.replace('Small.', '<!-- todo -->'))).toBe('error');
  });
});

describe('a proof for each criterion', () => {
  const row = '| The list is empty after a block | `packages/a/src/a.test.ts` |';
  const withRows = (...rows) => call('checkTemplate', fullBody.replace(row, rows.join('\n')), tree);
  const proof = (text) => withRows(`| It works | ${text} |`);

  test.each([
    ['a file on the branch', '`docs/a.md`'],
    ['a test by its name', '`105_sli.test.sql`: 12 new tests'],
    ['a line of a file', '`packages/a/src/a.test.ts:14`'],
    ['a command and what it printed', '`npm test -- a.test`: 4 passed'],
    ['a command with a pipe', '`npm run x \\| wc -l` prints 0'],
    ['a command that printed code', '`npm ls x`: `(empty)`'],
    ['a command that names a file it made', '`node a.mjs` refuses a new `0068_late.sql`'],
    ['a file from the root', '`./docs/a.md`'],
    ['a line on GitHub', '`packages/a/src/a.test.ts#L20`'],
    ['one test in a file', '`a.test.ts › opens`'],
    ['a file without backticks', 'packages/a/src/a.test.ts, 3 new tests'],
    ['a file without an ending', '`CODEOWNERS`'],
    ['a file at the end of a sentence', 'See **docs/a.md**.'],
    ['a file in quotes', '“docs/a.md”'],
    ['a route', '`apps/mobile/app/+not-found.tsx`'],
    ['a command after cd', '`cd supabase/functions && deno test --allow-read=.`: 212 passed'],
    ['a command as typed', '`$ E2E=1 npm test -- x`: 4 passed'],
    ['a query', '`select count(*) from a` returns 0'],
    ['a link', '[after](https://example.com/a.png)'],
    ['something done by hand', 'By hand: ran the migration twice, and nothing changed'],
  ])('%s counts', (_, text) => expect(proof(text)).toMatchObject({ level: 'ok' }));

  test.each([
    ['nothing', '', 'is empty'],
    ['a stand-in', 'TBD', 'is empty'],
    ['a dash', '-', 'is empty'],
    ['a bare claim', 'Tests pass', 'points at nothing'],
    ['CI', 'CI is green', 'points at nothing'],
    ['what every pull request runs', '`npm run pr-ready` passed', 'every pull request runs'],
    [
      'a command without its answer',
      '`npm test -- a.test`',
      "doesn't say what the command printed",
    ],
    ['a file that is not there', '`packages/a/src/b.test.ts`', "isn't on this branch"],
    ['the end of another name', '`5_sli.test.sql`', "isn't on this branch"],
    ['by hand, without what was seen', 'By hand: checked', 'points at nothing'],
  ])('%s does not', (_, text, why) => {
    expect(proof(text)).toMatchObject({ level: 'error', message: expect.stringContaining(why) });
  });

  test('one row without a proof is enough, and the message names it', () => {
    const { level, message } = withRows(row, '| Nobody else sees it | |');
    expect(level).toBe('error');
    expect(message).toContain('"Nobody else sees it" is empty');
    expect(message).not.toContain('The list is empty');
  });

  test('the template as it comes, a proof alone and no table at all fail', () => {
    expect(withRows('| | |').level).toBe('error');
    expect(withRows('| | `docs/a.md` |').message).toContain('no criterion');
    expect(withRows('| Counted | `ls | wc -l`: 3 |').message).toContain('a cell too many');
    const noTable = fullBody.replace('| Done when | Proof |\n| --- | --- |\n' + row, 'All of it.');
    expect(call('checkTemplate', noTable, tree).message).toContain('needs a table');
  });

  test('reads a table as GitHub does', () => {
    const table = (...lines) =>
      call(
        'checkTemplate',
        fullBody.replace(/\| Done when[^]*?a\.test\.ts` \|/, lines.join('\n')),
        tree,
      );
    const head = ['| Done when | Proof |', '| --- | --- |'];
    // Without outer pipes, with a number column, with Windows line ends, and in two tables.
    expect(table('Done when | Proof', '--- | ---', 'It works | `docs/a.md`').level).toBe('ok');
    expect(
      table('| # | Done when | Proof |', '|---|:-:|---|', '| 1 | It works | `docs/a.md` |').level,
    ).toBe('ok');
    expect(call('checkTemplate', fullBody.replace(/\n/g, '\r\n'), tree).level).toBe('ok');
    const two = table(...head, '| It works | `docs/a.md` |', '', ...head, '| So does this | TBD |');
    expect(two.message).toContain('"So does this" is empty');
    expect(two.message).not.toContain('"Done when" is');
    expect(table(...head, '| It works | `docs/a.md` |', 'So does this | none yet').level).toBe(
      'error',
    );
    expect(table(head[0], '| It works | TBD |', '| It opens | `docs/a.md` |').level).toBe('error');
  });

  test('no row goes unread', () => {
    const good = '| It works | `docs/a.md` |';
    const rows = (...more) => withRows(good, ...more).level;
    expect(rows('', '| It opens | TBD |')).toBe('error');
    expect(rows('', '| Done when | Proof |', '| It opens | TBD |')).toBe('error');
    expect(rows('', '| Done when | How |', '| --- | --- |', '| It opens | TBD |')).toBe('error');
    expect(rows('', 'Done when | How', '--- | ---', 'It opens | TBD')).toBe('error');
    expect(rows('#12 opens | TBD')).toBe('error');
    expect(rows('- a note', '', 'More text.')).toBe('ok');
    expect(rows('1. a note')).toBe('ok');
    expect(rows('```', '| id | n |', '| 1 | 2 |', '```')).toBe('ok');
    const head = '| Done when | Notes | Proof |\n| --- | --- | --- |\n';
    const noted = (line) =>
      call(
        'checkTemplate',
        fullBody.replace(/\| Done when[^]*?a\.test\.ts` \|/, head + line),
        tree,
      );
    expect(noted('| It works | | `docs/a.md` |').level).toBe('ok');
    expect(noted('| | a note | `docs/a.md` |').message).toContain('no criterion');
  });
});

describe('the description', () => {
  const change = (...paths) => paths.map((p) => ({ path: p, added: 1, deleted: 1 }));
  const template = (over) =>
    Object.fromEntries(
      call('runGates', { body: fullBody, files: change('docs/a.md'), tree, ...over }),
    ).Template;

  test('a change that waits for the owner takes his form, and the others either one', () => {
    const workflow = change('.github/workflows/ci.yml');
    expect(template({ files: workflow }).level).toBe('error');
    expect(template({ files: workflow, body: ownerBody }).level).toBe('ok');
    expect(template({ body: ownerBody }).level).toBe('ok');
    expect(template({}).level).toBe('ok');
    expect(template({ body: 'Hello' }).level).toBe('error');
  });

  test('Dependabot writes its own', () => {
    const pin = change('package.json', '.agents/pstack.json');
    const author = 'dependabot[bot]';
    expect(template({ files: pin, author, body: 'Bumps x.' }).level).toBe('ok');
  });
});

describe('UI evidence', () => {
  const ui = [{ path: 'apps/mobile/app/index.tsx', added: 3, deleted: 1 }];

  const shots = (n) =>
    Array.from({ length: n }, (_, i) => `![shot ${i}](https://example.com/${i}.png)`).join('\n');

  test('agent PRs that change UI need before and after screenshots in light and dark', () => {
    expect(call('checkUiEvidence', fullBody, ui, { isAgent: true }).level).toBe('error');
    const one = fullBody + '\n![home](https://example.com/home.png)';
    expect(call('checkUiEvidence', one, ui, { isAgent: true }).level).toBe('error');
    expect(call('checkUiEvidence', fullBody + '\n' + shots(4), ui, { isAgent: true }).level).toBe(
      'ok',
    );
    const tags = fullBody + '\n' + '<img src="a.png">'.repeat(4);
    expect(call('checkUiEvidence', tags, ui, { isAgent: true }).level).toBe('ok');
    const noChange = fullBody + '\nNo UI change: only a test id was added.';
    expect(call('checkUiEvidence', noChange, ui, { isAgent: true }).level).toBe('ok');
    const noReason = fullBody + '\nNo UI change:\n\nMore text.';
    expect(call('checkUiEvidence', noReason, ui, { isAgent: true }).level).toBe('error');
  });

  test('linked screenshots count, each address once', () => {
    const linked = (n) =>
      Array.from({ length: n }, (_, i) => `[shot ${i}](https://example.com/${i}.png)`).join('\n');
    expect(call('checkUiEvidence', fullBody + '\n' + linked(4), ui, { isAgent: true }).level).toBe(
      'ok',
    );
    expect(call('checkUiEvidence', fullBody + '\n' + linked(3), ui, { isAgent: true }).level).toBe(
      'error',
    );
    // As an agent's link to GitHub rewrites an image tag: "!" dropped, address in backticks.
    const rewritten = Array.from(
      { length: 4 },
      (_, i) => `[shot ${i}](\`\` https://example.com/${i}.png \`\`)`,
    ).join('\n');
    expect(call('checkUiEvidence', fullBody + '\n' + rewritten, ui, { isAgent: true }).level).toBe(
      'ok',
    );
    // The same address four times is one screenshot; linked and shown is one too.
    const same = '[a](https://example.com/a.png)\n'.repeat(3) + '![a](https://example.com/a.png)';
    expect(call('checkUiEvidence', fullBody + '\n' + same, ui, { isAgent: true }).level).toBe(
      'error',
    );
    // A link that isn't an image file is not a screenshot.
    const pages = Array.from({ length: 4 }, (_, i) => `[p${i}](https://example.com/${i})`).join(
      '\n',
    );
    expect(call('checkUiEvidence', fullBody + '\n' + pages, ui, { isAgent: true }).level).toBe(
      'error',
    );
  });

  test('a line describing screenshots is not screenshots', () => {
    const described = fullBody + '\nUI screenshots: five tabs show their titles in light and dark.';
    expect(call('checkUiEvidence', described, ui, { isAgent: true }).level).toBe('error');
  });

  test('screenshots outside Verification or in a comment do not count', () => {
    const outside = fullBody.replace('## Why', `## Why\n${shots(4)}`);
    expect(call('checkUiEvidence', outside, ui, { isAgent: true }).level).toBe('error');
    const hidden = `${fullBody}\n<!-- ${shots(4)} -->`;
    expect(call('checkUiEvidence', hidden, ui, { isAgent: true }).level).toBe('error');
  });

  test('theme, style and image files always need screenshots', () => {
    const noChange = fullBody + '\nNo UI change: token values only.';
    for (const file of [
      'packages/ui/tailwind.config.js',
      'apps/mobile/global.css',
      'apps/mobile/assets/icon.png',
    ]) {
      const files = [{ path: file, added: 1, deleted: 1 }];
      expect(call('checkUiEvidence', noChange, files, { isAgent: true }).level).toBe('error');
      expect(
        call('checkUiEvidence', fullBody + '\n' + shots(4), files, { isAgent: true }).level,
      ).toBe('ok');
    }
  });

  test('app config and app source count as UI', () => {
    for (const file of ['apps/mobile/app.config.ts', 'apps/mobile/src/feed/PostCard.tsx']) {
      const files = [{ path: file, added: 1, deleted: 0 }];
      expect(call('checkUiEvidence', fullBody, files, { isAgent: true }).level).toBe('error');
    }
  });

  test('human PRs and non-UI changes need none', () => {
    expect(call('checkUiEvidence', fullBody, ui, { isAgent: false }).level).toBe('ok');
    const docs = [{ path: 'docs/a.md', added: 1, deleted: 0 }];
    expect(call('checkUiEvidence', fullBody, docs, { isAgent: true }).level).toBe('ok');
  });

  test('agent branches are recognised', () => {
    expect(call('isAgentPr', { branch: 'claude/arc-1' })).toBe(true);
    expect(call('isAgentPr', { branch: 'logan/fix', author: 'logandelafosse' })).toBe(false);
  });
});

describe('test line limit', () => {
  test('tests count apart from production lines', () => {
    const files = [
      { path: 'packages/kernel/src/a.ts', added: 100, deleted: 0 },
      { path: 'packages/kernel/src/__tests__/a.test.ts', added: 900, deleted: 0 },
      { path: 'apps/mobile/__tests__/b.test.tsx', added: 50, deleted: 0 },
      { path: 'supabase/tests/105_x.test.sql', added: 300, deleted: 0 },
      { path: 'supabase/functions/x/handler_test.ts', added: 20, deleted: 0 },
    ];
    expect(call('countProductionLines', files)).toBe(100);
    expect(call('countTestLines', files)).toBe(1270);
  });

  test('2,000 test lines pass and 2,001 fail', () => {
    const t = (n) => [{ path: 'supabase/tests/1_a.test.sql', added: n, deleted: 0 }];
    expect(call('checkTestLimit', t(2000)).level).toBe('ok');
    expect(call('checkTestLimit', t(2001)).level).toBe('error');
  });
});

describe('design line', () => {
  const ui = [{ path: 'apps/mobile/app/index.tsx', added: 3, deleted: 1 }];

  test('an agent UI PR names the design part it follows', () => {
    expect(call('checkDesignLine', fullBody, ui, { isAgent: true }).level).toBe('error');
    const named = fullBody + '\nDesign: profile card, rounded white card on the warm ground.';
    expect(call('checkDesignLine', named, ui, { isAgent: true }).level).toBe('ok');
    const empty = fullBody + '\nDesign:\n\nMore text.';
    expect(call('checkDesignLine', empty, ui, { isAgent: true }).level).toBe('error');
    expect(
      call('checkDesignLine', fullBody + '\n<!-- Design: x -->', ui, { isAgent: true }).level,
    ).toBe('error');
  });

  test('human PRs and non-UI changes need none', () => {
    expect(call('checkDesignLine', fullBody, ui, { isAgent: false }).level).toBe('ok');
  });
});

describe('Dependabot', () => {
  test('skips the template but keeps the line limits', () => {
    const files = [{ path: 'packages/kernel/src/a.ts', added: 1200, deleted: 0 }];
    const results = call('runGates', {
      body: 'Bumps x from 1 to 2.',
      files,
      branch: 'dependabot/npm_and_yarn/x-2',
      author: 'dependabot[bot]',
    });
    const byName = Object.fromEntries(results);
    expect(byName['Line limit'].level).toBe('error');
    expect(byName.Template.level).toBe('ok');
    expect(byName['UI evidence']).toBeUndefined();
  });
});

describe('stack base', () => {
  const stack = path.join(root, '.agents/scripts/lib/stack.mjs');
  // A fake git: refs and their ancestry as data.
  function base(graph, current = 'feature') {
    const code = `import { stackBase } from ${JSON.stringify(stack)};
      const g = ${JSON.stringify(graph)};
      const git = {
        refs: () => Object.keys(g.distance),
        isAncestor: (a, b) => b === 'HEAD' ? g.inHead.includes(a) : g.inMain.includes(a),
        distance: (a) => g.distance[a],
        sameCommit: (a) => a === g.same,
      };
      process.stdout.write(stackBase({ current: ${JSON.stringify(current)}, git }));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    if (res.status !== 0) throw new Error(res.stderr);
    return res.stdout;
  }

  test('picks the closest unmerged branch in HEAD history', () => {
    expect(
      base({
        distance: {
          'origin/main': 9,
          'origin/claude/k1': 3,
          'origin/claude/k2': 1,
          'origin/old': 5,
        },
        inHead: ['origin/main', 'origin/claude/k1', 'origin/claude/k2', 'origin/old'],
        inMain: ['origin/old'],
      }),
    ).toBe('origin/claude/k2');
  });

  test('falls back to origin/main, ignoring the branch itself', () => {
    expect(
      base({
        distance: { 'origin/main': 2, 'origin/feature': 0 },
        inHead: ['origin/main', 'origin/feature'],
        inMain: [],
        same: 'origin/feature',
      }),
    ).toBe('origin/main');
  });
});

test('pr-ready names the CI checks it did not run for the files changed', () => {
  const names = (...paths) => call('checksNotRun', paths).map((c) => c.split(':')[0]);
  expect(names('docs/testing.md')).toEqual(['secrets']);
  expect(names('supabase/migrations/0090_x.sql')).toEqual(['db', 'secrets']);
  expect(names('supabase/functions/x/handler.ts')).toEqual(['functions', 'secrets']);
  expect(names('packages/ui/src/Card.tsx')).toEqual(['build', 'secrets']);
  expect(names('tools/export-all.js')).toEqual(['build', 'secrets']);
  expect(names('tools/release/check-export.js')).toEqual(['build', 'secrets']);
});

describe("the gate as CI runs it: main's copy, the pull request as data", () => {
  let dir;
  let main;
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

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-gates-'));
    git('init', '-q', '-b', 'main');
    fs.cpSync(path.join(root, '.agents/scripts'), path.join(dir, '.agents/scripts'), {
      recursive: true,
    });
    write('package.json', JSON.stringify({ scripts: { test: 'jest', typo: 'expo start' } }));
    write('supabase/migrations/0001_a.sql', 'select 1;\n'.repeat(20));
    write('packages/kernel/package.json', '{"scripts":{"typecheck":"tsc --noEmit"}}');
    write('packages/a/src/a.test.ts', 'test\n');
    write('README.md', 'Hello\n');
    git('add', '-A');
    git('commit', '-qm', 'main');
    main = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'change');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Commits what the pull request changes, then runs the gate from a checkout of main. */
  function gate(body = fullBody) {
    git('add', '-A');
    git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    const event = path.join(dir, '.git', 'event.json');
    fs.writeFileSync(
      event,
      JSON.stringify({
        pull_request: {
          body,
          user: { login: 'someone' },
          head: { ref: 'fix/x', sha: head },
          base: { sha: main },
        },
      }),
    );
    const env = {
      ...process.env,
      GITHUB_EVENT_NAME: 'pull_request_target',
      GITHUB_EVENT_PATH: event,
    };
    const script = '.agents/scripts/pr-gates.mjs';
    const res = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env });
    return { status: res.status, out: res.stdout + res.stderr };
  }

  test('an ordinary change passes', () => {
    write('README.md', 'Hello again\n');
    write('package.json', JSON.stringify({ scripts: { test: 'jest', typo: 'expo start --go' } }));
    write('supabase/migrations/0002_b.sql', 'select 2;\n');
    expect(gate()).toEqual({
      status: 0,
      out: expect.stringContaining('Owner review: Not needed'),
    });
  });

  test('a description never gives GitHub a command', () => {
    write('README.md', 'Hello again\n');
    const { out } = gate(
      fullBody.replace('The list is empty after a block | `', 'x\r::error::y ##[error]z | `no-'),
    );
    expect(out).toContain('x ::error::y ## [error]z');
    expect(out).not.toMatch(/\r|##\[/);
  });

  test('a proof is looked for in the pull request, not on main', () => {
    write('packages/a/src/new.test.ts', 'test\n');
    expect(gate(fullBody.replace('a.test.ts', 'new.test.ts')).status).toBe(0);
    git('checkout', '-q', 'change');
    fs.rmSync(path.join(dir, 'packages/a/src/a.test.ts'));
    expect(gate()).toEqual({ status: 1, out: expect.stringContaining("isn't on this branch") });
  });

  test("a change that raises its own size limit is still held to main's", () => {
    const rulesFile = '.agents/scripts/lib/pr-rules.mjs';
    const text = fs.readFileSync(path.join(dir, rulesFile), 'utf8');
    write(rulesFile, text.replace('PRODUCTION_LINE_LIMIT = 1000', 'PRODUCTION_LINE_LIMIT = 9999'));
    write('packages/kernel/src/a.ts', 'export {};\n'.repeat(1001));
    const { status, out } = gate(ownerBody);
    expect(status).toBe(1);
    expect(out).toContain('1001 production lines changed; the limit is 1000');
  });

  test('code that git calls binary still counts', () => {
    write('packages/kernel/src/a.ts', `// \0\n${'export {};\n'.repeat(1001)}`);
    expect(gate().out).toContain('1002 production lines changed; the limit is 1000');
  });

  test('a description that misses a heading fails', () => {
    write('README.md', 'Hello again\n');
    expect(gate('## Why\nBecause.').status).toBe(1);
  });

  test.each([
    ['an edited migration', () => write('supabase/migrations/0001_a.sql', 'select 3;\n')],
    ['a moved migration', () => git('mv', 'supabase/migrations/0001_a.sql', 'old.sql')],
    ['a deleted migration', () => git('rm', '-q', 'supabase/migrations/0001_a.sql')],
    ['another test command', () => write('package.json', '{"scripts":{"test":"true"}}')],
    [
      'a command that runs before the tests',
      () => write('package.json', '{"scripts":{"test":"jest","pretest":"rm -r tools"}}'),
    ],
    ['a workspace command', () => write('packages/kernel/package.json', '{"scripts":{}}')],
    [
      'a workspace left out',
      () => write('package.json', '{"workspaces":["!packages/kernel"],"scripts":{"test":"jest"}}'),
    ],
    [
      'a package.json that becomes a link',
      () => {
        const file = path.join(dir, 'packages/kernel/package.json');
        const text = fs.readFileSync(file, 'utf8');
        fs.rmSync(file);
        fs.symlinkSync(text, file);
      },
    ],
    ['a package.json nobody can read', () => write('package.json', '{')],
    ['a package.json that moves away', () => git('mv', 'package.json', 'other.json')],
    [
      'a workflow beside a file whose name starts with a tab',
      () => {
        write('\tz', 'x\n');
        write('.github/workflows/ci.yml', 'on: push\n');
      },
    ],
    ['a workflow with an odd name', () => write('.github/workflows/é "x".yml', 'on: push\n')],
  ])('%s waits for the owner', (_, change) => {
    change();
    const { status, out } = gate();
    expect([status, out]).toEqual([
      1,
      expect.stringContaining("Waits for the owner's press of Approve: the merge rules"),
    ]);
  });
});
