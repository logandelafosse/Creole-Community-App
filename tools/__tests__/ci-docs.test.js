const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function jobNames(workflow) {
  const lines = workflow.split('\n');
  const start = lines.indexOf('jobs:');
  return lines
    .slice(start + 1)
    .map((line) => /^ {2}([a-z][\w-]*):\s*$/.exec(line)?.[1])
    .filter(Boolean);
}

describe('CI workflow and docs/testing.md', () => {
  const ci = read('.github/workflows/ci.yml');
  const doc = read('docs/testing.md');

  test('has the four core jobs', () => {
    expect(jobNames(ci)).toEqual(expect.arrayContaining(['lint', 'typecheck', 'test', 'build']));
  });

  test('docs/testing.md names every CI job', () => {
    for (const job of jobNames(ci)) expect(doc).toContain(`\`${job}\``);
  });

  test('every run on main finishes, and a new push to a pull request replaces the run before it', () => {
    const [, group] = /^concurrency:\n {2}group: (.+)$/m.exec(ci);
    expect(group).toBe("ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}");
  });

  test('the secret scan reads only main and the pull request, in CI and in the docs', () => {
    const scan =
      '--ignore-gitleaks-allow --log-opts="--full-history --remerge-diff --text HEAD --" .';
    expect(ci).toContain(scan);
    expect(doc).toContain(scan);
    expect(read('.agents/scripts/lib/pr-rules.mjs')).toContain(scan);
  });

  test('every workflow sets permissions and pins actions by SHA', () => {
    const dir = path.join(root, '.github', 'workflows');
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text).toMatch(/^permissions:/m);
      for (const [, ref] of text.matchAll(/uses:\s*[\w.-]+\/[\w./-]+@(\S+)/g)) {
        expect(ref).toMatch(/^[0-9a-f]{40}$/);
      }
    }
  });
});
