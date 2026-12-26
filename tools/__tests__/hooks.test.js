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

  const migration = fs
    .readdirSync(path.join(root, 'supabase/migrations'))
    .find((f) => f.endsWith('.sql'));
  const workflow = path.join(root, '.github/workflows/ci.yml');

  test('gives the same answer from any folder of the repo', () => {
    const from = (dir, file_path) =>
      runHook('hook-guard-paths.mjs', { cwd: path.join(root, dir), tool_input: { file_path } });
    expect(from('apps/mobile', workflow).status).toBe(2);
    expect(from('apps/mobile', '../../.github/workflows/ci.yml').status).toBe(2);
    expect(from('supabase', path.join(root, 'supabase/migrations', migration)).status).toBe(2);
    expect(from('supabase', `migrations/${migration}`).status).toBe(2);
    expect(from('apps/mobile', path.join(root, 'README.md')).status).toBe(0);
  });

  test('knows a second worktree of the repo, and leaves other folders alone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
    try {
      const file = path.join(dir, '.github/workflows/ci.yml');
      expect(edit(file).status).toBe(0);
      const hook = '.agents/scripts/hook-guard-paths.mjs';
      fs.mkdirSync(path.join(dir, path.dirname(hook)), { recursive: true });
      fs.writeFileSync(path.join(dir, hook), '');
      expect(edit(file).status).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  const bash = (command, cwd = root) =>
    runHook('hook-guard-paths.mjs', { cwd, tool_name: 'Bash', tool_input: { command } });

  test.each([
    'echo "on: push" > .github/workflows/new.yml',
    "cat >> .github/workflows/ci.yml <<'EOF'\n# x\nEOF",
    'npm test && sed -i "s/a/b/" .github/workflows/ci.yml',
    'sed -Ei.bak s/a/b/ ./.github/workflows/*.yml',
    'perl -pi -e "s/a/b/" .github/workflows/ci.yml',
    'cat x.yml | tee .github/workflows/ci.yml',
    'cp /tmp/ci.yml .github/workflows/',
    'cp /tmp/ci.yml .github/workflows',
    'mv .github/workflows/ci.yml /tmp/',
    'git rm -q .github/workflows/ci.yml',
    'git mv .github/workflows/ci.yml .github/workflows/main.yml',
    'cd .github && rm workflows/ci.yml',
    '(cd supabase; echo x >> invariant_exemptions.sql)',
    'echo x >> "$CLAUDE_PROJECT_DIR/.github/workflows/ci.yml"',
    'sudo tee -a .github/CODEOWNERS <<< "x"',
    `sed -i s/a/b/ supabase/migrations/${migration}`,
    'sed -i s/a/b/ supabase/migrations/*.sql',
    'npx x > packages/kernel/src/database.types.ts',
  ])('refuses a shell command that writes a protected file: %s', (command) => {
    const result = bash(command);
    expect([result.status, result.stderr]).toEqual([2, expect.stringMatching(/^Refused: .+ is/)]);
  });

  test('refuses it from a subfolder too', () => {
    const cwd = path.join(root, 'apps/mobile');
    expect(bash('echo x > ../../.github/workflows/ci.yml', cwd).status).toBe(2);
    expect(bash('cd "$ROOT/.github" && echo x > workflows/ci.yml', cwd).status).toBe(2);
    expect(bash('echo x > .github/workflows/ci.yml', cwd).status).toBe(0);
  });

  test.each([
    'cat .github/workflows/ci.yml',
    'sed -n 1,20p .github/workflows/ci.yml > /tmp/part.yml',
    'grep -rn npm .github/workflows 2>/dev/null | head',
    'cp .github/workflows/ci.yml /tmp/ci.yml',
    'git diff origin/main -- .github/workflows; git add -A',
    'git commit -m "docs: say what .github/workflows/ci.yml > does"',
    "cat > docs/x.md <<'EOF'\necho x > .github/workflows/ci.yml\nEOF",
    'cp /tmp/new.sql supabase/migrations/9999_new.sql',
    'echo "select 1;" > supabase/migrations/9999_new.sql',
    'npm run types:gen',
    'echo "an open quote',
  ])('allows a shell command that does not: %s', (command) => {
    expect(bash(command)).toMatchObject({ status: 0, stderr: '' });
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

  test('lets a complete description through, however it is written', () => {
    write('pr.md', complete);
    write('old.md', good);
    const heredoc = `<<'EOF'\n${complete}\nEOF\n`;
    for (const command of [
      'gh pr create --title "x" --body-file pr.md',
      `gh pr create --title x --body "${complete}"`,
      `gh pr create --title x --body '${complete}'`,
      `gh pr create --title x --body "$(cat ${heredoc})"`,
      `gh api repos/kv/app/pulls -f title=x -f body="${complete}"`,
      `cat > old.md ${heredoc}gh pr create --title x --body-file old.md`,
      `cat > old.md ${heredoc}gh pr create --title x --body-file ./old.md`,
      `gh pr create --title x --body-file - ${heredoc}`,
    ]) {
      expect(bash(command)).toMatchObject({ status: 0, stderr: '' });
    }
    // What the same call writes counts, not the file it replaces.
    const worse = `cat > pr.md <<'EOF'\n${good}\nEOF\ngh pr create --body-file pr.md`;
    expect(bash(worse).status).toBe(2);
  });

  test('reads options only from the command that opens the PR', () => {
    write('pr.md', complete);
    write('msg.txt', 'fix: x');
    write('sub/pr.md', good);
    expect(bash('git log -F msg.txt && gh pr create --body-file pr.md').status).toBe(0);
    expect(bash('cd sub && ls; cd .. && gh pr create --body-file pr.md').status).toBe(0);
    expect(bash('cd sub && gh pr create \\\n  --title x \\\n  --body-file pr.md').status).toBe(2);
    expect(bash('(cd sub && git push); gh pr create --body-file pr.md').status).toBe(0);
    expect(bash('(cd sub && gh pr create --body-file pr.md)').status).toBe(2);
    expect(bash('gh pr create -F sub/pr.md --body-file pr.md').status).toBe(0);
    const tabbed = complete.replace(/^/gm, '\t');
    expect(bash(`gh pr create -F - <<-'EOF'\n${tabbed}\n\tEOF\n`).status).toBe(0);
  });

  test('checks the branch named by --head, and leaves one it does not have alone', () => {
    write('pr.md', good);
    git('update-ref', 'refs/remotes/origin/claude/docs', 'origin/main');
    expect(bash('gh pr create --head claude/docs --body-file pr.md').status).toBe(0);
    expect(bash('gh pr create --head claude/gone --body-file pr.md').status).toBe(0);
    expect(bash('gh pr create --head claude/screen --body-file pr.md').status).toBe(2);
  });

  test('leaves other commands, other repositories and what it cannot read alone', () => {
    write('pr.md', good);
    const notes = "<<'EOF'\n## PR gates\nRun gh pr create --body x\nEOF";
    for (const command of [
      'npm test',
      'gh pr view 12',
      'gh api repos/kv/app/pulls --jq length',
      'gh pr create --repo other/app --body-file pr.md',
      'gh pr create --body-file "$BODY"',
      'gh pr create --body "$(make-body)"',
      'gh pr create --web --body-file pr.md',
      'sed -i s/a/b/ pr.md && gh pr create --body-file pr.md',
      `cat >> notes.md ${notes}`,
      `git commit -m "$(cat ${notes}\n)"`,
      `gh api -X POST repos/kv/app/issues -f title=x -f body="$(cat ${notes}\n)"`,
      'gh api repos/kv/app/pulls --jq length; gh api repos/kv/app/issues/5/comments -F body=@pr.md',
      'echo "an open quote',
    ]) {
      expect(bash(command)).toMatchObject({ status: 0, stderr: '' });
    }
  });

  test('lets a call through when it changes the description or the branch first', () => {
    write('pr.md', good);
    for (const command of [
      'gh pr create --title x --body "$(cat <<EOF\n$(cat body.txt)\nEOF\n)"',
      'echo "$(cp good.md pr.md)"; gh pr create --body-file pr.md',
      'git log -1 --output=pr.md; gh pr create --body-file pr.md',
      'git branch -m claude/docs; gh pr create --body-file pr.md',
      `cat > new.md <<EOF\n${good}\n[before]($BASE/1.png)\nEOF\ngh pr create --body-file new.md`,
      "python3 - <<'PY'\nopen('pr.md','w').write('x')\nPY\ngh pr create --body-file pr.md",
      'node make.mjs && gh pr create --body-file pr.md',
      'git checkout main && gh pr create --body-file pr.md',
      'git rm apps/mobile/app/home.tsx && git commit -m x && gh pr create --body-file pr.md',
      'GH_REPO=other/app gh pr create --body-file pr.md',
      "cat > doc.md <<'END-DOC'\n<<'EOF'\n  EOF\ngh pr create --body-file pr.md\nEND-DOC",
    ]) {
      expect(bash(command)).toMatchObject({ status: 0, stderr: '' });
    }
    expect(bash('git push -u origin x 2>&1 | tail -1; gh pr create -F pr.md').status).toBe(2);
    expect(bash('gh pr create -Bmain -Fpr.md').status).toBe(2);
  });
});
