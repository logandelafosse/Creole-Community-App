const { spawnSync } = require('node:child_process');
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

const fullBody = [
  '## Why',
  'Because.',
  '## What changed',
  'Things.',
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
    expect(call('checkTemplate', fullBody).level).toBe('ok');
  });

  test('a missing or empty heading fails', () => {
    expect(call('checkTemplate', fullBody.replace('## Tradeoffs\nNone.\n', '')).level).toBe(
      'error',
    );
    expect(call('checkTemplate', fullBody.replace('Small.', '<!-- todo -->')).level).toBe('error');
  });
});

describe('protected files', () => {
  const change = (...paths) => paths.map((p) => ({ path: p, added: 1, deleted: 1 }));
  const gate = (body, files) => call('checkProtectedFiles', body, files);
  const approved = `${fullBody}\nOwner approved: "yes, add the job", 25 December`;

  test("a protected file needs a line with the owner's yes", () => {
    for (const file of [
      '.github/workflows/ci.yml',
      '.github/CODEOWNERS',
      'supabase/invariant_exemptions.sql',
      '.agents/pstack.json',
    ]) {
      const without = gate(fullBody, change('docs/a.md', file));
      expect([without.level, without.message]).toEqual(['error', expect.stringContaining(file)]);
      expect(gate(approved, change(file)).level).toBe('ok');
    }
    expect(gate(fullBody, change('docs/a.md', '.github/pull_request_template.md')).level).toBe(
      'ok',
    );
  });

  test('an empty line or one in a comment does not count', () => {
    const files = change('.github/workflows/ci.yml');
    expect(gate(`${fullBody}\nOwner approved:  `, files).level).toBe('error');
    expect(gate(`${fullBody}\nOwner approved:\n\nMore text.`, files).level).toBe('error');
    expect(gate(`${fullBody}\r\nOwner approved: \r\nMore text.`, files).level).toBe('error');
    expect(gate(`${fullBody}\n<!-- Owner approved: yes -->`, files).level).toBe('error');
  });

  test('a file moved into or out of a protected folder counts', () => {
    for (const name of [
      '.github/{workflows => old}/ci.yml',
      '{.github/workflows => docs}/ci.yml',
      'ci.yml => .github/workflows/ci.yml',
    ]) {
      expect(gate(fullBody, change(name)).level).toBe('error');
    }
  });

  test('any branch and author is asked, but not Dependabot; no description only warns', () => {
    const files = change('.github/workflows/ci.yml');
    const run = (over) =>
      Object.fromEntries(call('runGates', { body: fullBody, files, ...over }))['Protected files']
        ?.level;
    expect(run({ branch: 'claude/x' })).toBe('error');
    expect(run({ branch: 'fix/x', author: 'someone' })).toBe('error');
    const dependabot = { branch: 'dependabot/x', author: 'dependabot[bot]' };
    expect(run(dependabot)).toBeUndefined();
    const pin = change('package.json', '.agents/pstack.json');
    expect(run({ ...dependabot, files: pin })).toBe('error');
    expect(run({ ...dependabot, files: pin, body: approved })).toBe('ok');
    expect(run({ branch: 'fix/x', checkBody: false })).toBe('warn');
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
