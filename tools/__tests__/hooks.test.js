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
  test('the settings run it for edits and for shell commands', () => {
    const { hooks } = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
    const guard = hooks.PreToolUse.find((h) =>
      h.hooks.some((x) => x.command.includes('hook-guard-paths.mjs')),
    );
    expect(guard.matcher.split('|')).toEqual(
      expect.arrayContaining(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']),
    );
  });

  const edit = (file_path) =>
    runHook('hook-guard-paths.mjs', { tool_name: 'Edit', tool_input: { file_path } });

  test.each([
    '.github/workflows/ci.yml',
    'packages/kernel/src/database.types.ts',
    'supabase/invariant_exemptions.sql',
  ])('refuses %s', (file) => {
    const result = edit(file);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Refused/);
  });

  /** A small checkout of the repo with one migration on main and one the branch adds. */
  function withCheckout(run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
    const git = (...args) => {
      const res = spawnSync(
        'git',
        ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
        { encoding: 'utf8' },
      );
      if (res.status !== 0) throw new Error(res.stderr);
    };
    const write = (file) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), '-- test\n');
    };
    try {
      git('init', '-q');
      write('.agents/scripts/hook-guard-paths.mjs');
      write('supabase/migrations/0001_first.sql');
      git('add', '-A');
      git('commit', '-qm', 'first', '--no-gpg-sign');
      write('supabase/migrations/0002_mine.sql');
      const tool = (tool_input) => runHook('hook-guard-paths.mjs', { cwd: dir, tool_input }).status;
      run({
        git,
        change: (name) => tool({ file_path: `supabase/migrations/${name}` }),
        shell: (command) => tool({ command: `cd supabase/migrations && ${command}` }),
      });
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  }

  test('a migration main has stays as it is; a branch may change the one it adds', () => {
    withCheckout(({ git, change, shell }) => {
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      git('add', '-A');
      git('commit', '-qm', 'second', '--no-gpg-sign');
      expect(change('0001_first.sql')).toBe(2);
      expect(change('0002_mine.sql')).toBe(0);
      expect(change('0003_new.sql')).toBe(0);
      expect(shell('git mv 0002_mine.sql 0003_mine.sql')).toBe(0);
      expect(shell('mv 0002_mine.sql 0002_renamed.sql')).toBe(0);
      expect(shell('sed -i s/a/b/ 0002_*.sql')).toBe(0);
      expect(shell('git mv 0001_first.sql 0003_first.sql')).toBe(2);
      expect(shell('mv 0002_mine.sql 0001_first.sql')).toBe(2);
      expect(shell('sed -i s/a/b/ 000?_*.sql')).toBe(2);
      // Gone here, still on main.
      git('rm', '-q', 'supabase/migrations/0001_first.sql');
      expect(change('0001_first.sql')).toBe(2);
    });
  });

  test('where origin/main is not known, a migration that is there stays as it is', () => {
    withCheckout(({ change, shell }) => {
      expect(change('0001_first.sql')).toBe(2);
      expect(change('0002_mine.sql')).toBe(2);
      expect(change('0003_new.sql')).toBe(0);
      expect(shell('sed -i s/a/b/ *.sql')).toBe(2);
      expect(shell('sed -i s/a/b/ 0003_*.sql')).toBe(0);
      expect(shell('sed -i s/a/b/ 000[1-9]_*.sql')).toBe(2);
    });
  });

  const api = 'gh api repos/o/r';
  test.each([
    `${api}/actions/runs/1/pending_deployments -X POST -f state=approved`,
    `gh api --method=POST repos/o/r/actions/runs/1/pending_deployments --input a.json`,
    `cd docs && ${api}/actions/runs/1/pending_deployments -F 'environment_ids[]=1' -f state=approved`,
    `${api}/environments/live -X PUT`,
    `${api}/environments/live/deployment-branch-policies -f name=x`,
    `curl -s -XDELETE https://api.github.com/repos/o/r/environments/dev`,
    `curl --data '{}' https://api.github.com/repos/o/r/actions/runs/1/pending_deployments`,
    'gh secret set SUPABASE_DB_URL --env live',
  ])("refuses the owner's own press on GitHub: %s", (command) => {
    const result = bash(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/only the owner/);
  });

  test.each([
    `${api}/actions/runs/1/pending_deployments`,
    `${api}/environments/live`,
    `${api}/environments/live -X GET -f per_page=100`,
    `${api}/actions/workflows/hosted.yml/dispatches -X POST -f ref=main`,
    'git commit -m "docs: who may POST to /environments/live"',
    'grep -rn pending_deployments docs',
  ])('lets an agent look, and start a run: %s', (command) => {
    expect(bash(command).status).toBe(0);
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
    'cp /tmp/ci.yml .github/workflows/ci.yml 2>/dev/null',
    'cp /tmp/ci.yml .github/workflows/ci.yml 2> /dev/null',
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
    "sed -i '' s/a/b/ .github/workflows/ci.yml",
    'sed -i -e s/a/b/ -e s/c/d/ .github/workflows/ci.yml',
    'sed --in-place --expression=s/a/b/ .github/workflows/ci.yml',
    'perl -i -pe s/a/b/ .github/workflows/ci.yml',
    'grep ">" docs/a.md > .github/workflows/ci.yml',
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
    'grep ">" .github/workflows/ci.yml',
    "grep -c '>' supabase/invariant_exemptions.sql",
    'sed -i supabase/invariant_exemptions.sql docs/x.md',
    'sed -i -e "s/../.github/workflows/ci.yml/" docs/x.md',
    'sed -i "/x/../../.github/workflows/ci.yml" docs/x.md',
    'perl -pi -e "s/../.github/workflows/ci.yml/" docs/x.md',
    'cp .github/workflows/ci.yml "$TMPDIR/.github/workflows/ci.yml"',
    'echo x > ${TMPDIR}/supabase/invariant_exemptions.sql',
    'echo x > docs/invariant_exemptions.md',
    'sed -i s/a/b/ supabase/tests/invariant_exemptions.sql',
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
  const proof =
    '## Acceptance\n\n| Done when | Proof |\n| --- | --- |\n| It opens | https://example.com/run |';
  const good = [proof, ...headings.map((h) => `## ${h}\n\nText.`)].join('\n\n');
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

  test('refuses a criterion whose proof is not on the branch', () => {
    const named = (file) => complete.replace('https://example.com/run', `\`${file}\``);
    write('pr.md', named('apps/mobile/app/gone.tsx'));
    expect(bash('gh pr create --body-file pr.md').stderr).toMatch(/isn't on this branch/);
    write('pr.md', named('apps/mobile/app/home.tsx'));
    expect(bash('gh pr create --body-file pr.md').status).toBe(0);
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
