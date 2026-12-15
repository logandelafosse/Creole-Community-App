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

describe('UI evidence', () => {
  const ui = [{ path: 'apps/mobile/app/index.tsx', added: 3, deleted: 1 }];

  test('agent PRs that change UI need evidence', () => {
    expect(call('checkUiEvidence', fullBody, ui, { isAgent: true }).level).toBe('error');
    const withShot = fullBody + '\n![home](https://example.com/home.png)';
    expect(call('checkUiEvidence', withShot, ui, { isAgent: true }).level).toBe('ok');
    const noChange = fullBody + '\nNo UI change: only a test id was added.';
    expect(call('checkUiEvidence', noChange, ui, { isAgent: true }).level).toBe('ok');
    const reviewed = fullBody + '\nUI screenshots: five tabs show their titles in light and dark.';
    expect(call('checkUiEvidence', reviewed, ui, { isAgent: true }).level).toBe('ok');
    const empty = fullBody + '\nUI screenshots:';
    expect(call('checkUiEvidence', empty, ui, { isAgent: true }).level).toBe('error');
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
