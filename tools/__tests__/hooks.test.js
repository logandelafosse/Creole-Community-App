const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

function runHook(script, payload) {
  return spawnSync(process.execPath, [path.join(root, '.agents/scripts', script)], {
    cwd: root,
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
}

describe('PreToolUse path guard', () => {
  const edit = (file_path) =>
    runHook('hook-guard-paths.mjs', { tool_name: 'Edit', tool_input: { file_path } });

  test.each([
    '.github/workflows/ci.yml',
    'packages/kernel/src/database.types.ts',
    'supabase/tests/invariant_exemptions.sql',
  ])('refuses %s', (file) => {
    const result = edit(file);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Refused/);
  });

  test('refuses an edit to an existing migration and allows a new one', () => {
    const dir = path.join(root, 'supabase', 'migrations');
    fs.mkdirSync(dir, { recursive: true });
    const existing = path.join(dir, '00000000000000_hook_test.sql');
    fs.writeFileSync(existing, '-- test\n');
    try {
      expect(edit('supabase/migrations/00000000000000_hook_test.sql').status).toBe(2);
      expect(edit('supabase/migrations/99999999999999_new.sql').status).toBe(0);
    } finally {
      fs.rmSync(existing);
    }
  });

  test('allows an ordinary source file', () => {
    expect(edit('packages/kernel/src/index.ts').status).toBe(0);
  });
});

describe('PostToolUse lint hook', () => {
  test('reports a lint error in the edited file', () => {
    const dir = fs.mkdtempSync(path.join(root, 'packages', 'kernel', 'src', 'hooktest-'));
    const file = path.join(dir, 'bad.ts');
    fs.writeFileSync(file, "import '@kv/identity';\nexport {};\n");
    try {
      const result = runHook('hook-post-edit.mjs', {
        tool_name: 'Write',
        tool_input: { file_path: file },
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/layers\/imports/);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  }, 60000);

  test('ignores files it cannot lint', () => {
    const file = path.join(os.tmpdir(), 'notes.md');
    fs.writeFileSync(file, '# notes\n');
    expect(runHook('hook-post-edit.mjs', { tool_input: { file_path: file } }).status).toBe(0);
  });
});

describe('PreToolUse pull request description', () => {
  const headings = ['Why', 'What changed', 'Scope', 'Tradeoffs', 'Blast Radius', 'Verification'];
  const good = headings.map((h) => `## ${h}\n\nText.`).join('\n\n');
  let dir;

  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };

  // A branch that changes a screen, in a clone of its own.
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-hook-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('remote', 'add', 'origin', 'https://github.com/kv/app.git');
    write('README.md', '# app\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', '-b', 'claude/screen');
    write('apps/mobile/app/home.tsx', 'export default null;\n');
    git('add', '.');
    git('commit', '-qm', 'screen');
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const open = (tool_name, tool_input) =>
    spawnSync(process.execPath, [path.join(root, '.agents/scripts/hook-pr-description.mjs')], {
      input: JSON.stringify({ cwd: dir, tool_name, tool_input }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      encoding: 'utf8',
    });
  const bash = (command) => open('Bash', { command });
  const shots = [1, 2, 3, 4].map((n) => `https://example.com/${n}.png`).join('\n');
  const complete = `${good}\n\n${shots}\n\nDesign: cards.\n`;

  test('refuses a UI change without screenshots, however the PR is opened', () => {
    write('pr.md', good);
    for (const result of [
      bash('gh pr create --title "x" --body-file pr.md'),
      bash("gh pr create --title x --body \"$(cat <<'EOF'\n" + good + '\nEOF\n)"'),
      bash('gh api -X POST repos/kv/app/pulls -f title=x -f head=claude/screen -F body=@pr.md'),
      open('mcp__github__create_pull_request', { owner: 'kv', repo: 'app', body: good }),
    ]) {
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/UI evidence: UI files changed/);
    }
  });

  test('refuses a missing heading', () => {
    write('pr.md', complete.replace('## Scope', '## Range'));
    expect(bash('gh pr create --body-file pr.md').stderr).toMatch(/Missing heading "## Scope"/);
  });

  test('lets a complete description through', () => {
    write('pr.md', complete);
    expect(bash('gh pr create --title "x" --body-file pr.md').status).toBe(0);
  });

  test('leaves other commands, other repositories and what it cannot read alone', () => {
    write('pr.md', good);
    for (const command of [
      'npm test',
      'gh pr view 12',
      'gh api repos/kv/app/pulls --jq length',
      'gh pr create --repo other/app --body-file pr.md',
      'gh pr create --body-file "$BODY"',
    ]) {
      expect(bash(command).status).toBe(0);
    }
  });
});
