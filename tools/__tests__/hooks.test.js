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
