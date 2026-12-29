// A reviewer's pass counts only for the code that was read (.agents/scripts/reviewed.mjs).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const numbers = Array.from({ length: 60 }, (_, i) => `export const n${i} = ${i};\n`).join('');
let dir;

const git = (...args) => {
  const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return res.stdout.trim();
};
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
const edit = (file, from, to) => {
  expect(read(file)).toContain(from);
  fs.writeFileSync(path.join(dir, file), read(file).replace(from, to));
  git('commit', '-qam', 'x');
};
const run = (args = [], env = {}) => {
  const res = spawnSync(process.execPath, ['.agents/scripts/reviewed.mjs', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
  return { status: res.status, out: res.stdout + res.stderr };
};
const body = (line, verdict = 'pass. They tried two pushes.') =>
  `## Verification\n\nRan it.\n\n**Reviewer's verdict:** ${verdict}\n\n${line}\n`;

/** What the reviewer copies out of their report. */
const line = () => run(['--base', 'main']).out.split('\n')[1];

/** The check as GitHub runs it: main's copy, with the pull request as data. */
function check(description, login = 'o') {
  const head = git('rev-parse', 'change');
  git('checkout', '-q', 'main');
  const event = path.join(dir, '.git', 'event.json');
  const pr = {
    body: description,
    user: { login },
    head: { ref: 'change', sha: head },
    base: { ref: 'main', sha: git('rev-parse', 'main') },
  };
  fs.writeFileSync(event, JSON.stringify({ pull_request: pr }));
  const res = run([], {
    GITHUB_EVENT_NAME: 'pull_request_target',
    GITHUB_EVENT_PATH: event,
  });
  git('checkout', '-q', 'change');
  return res;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewed-'));
  git('init', '-q', '-b', 'main');
  fs.cpSync(path.join(root, '.agents/scripts'), path.join(dir, '.agents/scripts'), {
    recursive: true,
  });
  fs.writeFileSync(path.join(dir, 'a.mjs'), numbers);
  fs.writeFileSync(path.join(dir, 'b.mjs'), numbers);
  git('add', '-A');
  git('commit', '-qm', 'main');
  git('checkout', '-qb', 'change');
  edit('a.mjs', 'n30 = 30', 'n30 = 31');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a pass for exactly this change is green', () => {
  expect(line()).toMatch(/^\*\*Reviewed change:\*\* [0-9a-f]{12}$/);
  expect(check(body(line()))).toEqual({
    status: 0,
    out: 'ok   A reviewer passed exactly this change.\n',
  });
});

test('one more push turns it red, and the message gives nothing to copy', () => {
  const first = body(line());
  edit('a.mjs', 'n31 = 31', 'n31 = 32');
  const { status, out } = check(first);
  expect(status).toBe(1);
  expect(out).toContain("The reviewer's pass is for other code than this.");
  expect(out).not.toMatch(/[0-9a-f]{12}/);
  expect(check(body(line())).status).toBe(0);
  // Taking the push back gives the reviewed code again.
  git('revert', '--no-edit', 'HEAD');
  expect(check(first).status).toBe(0);
});

test('a new file, a removed one and a file that may run are other code too', () => {
  const first = body(line());
  const start = git('rev-parse', 'HEAD');
  for (const change of [
    () => fs.writeFileSync(path.join(dir, 'c.mjs'), ''),
    () => fs.rmSync(path.join(dir, 'b.mjs')),
    () => fs.chmodSync(path.join(dir, 'b.mjs'), 0o755),
  ]) {
    git('reset', '-q', '--hard', start);
    change();
    git('add', '-A');
    git('commit', '-qm', 'x');
    expect(check(first).status).toBe(1);
  }
});

test('merging main in keeps the pass, unless main changed the lines around it', () => {
  const first = body(line());
  git('checkout', '-q', 'main');
  edit('b.mjs', 'n30 = 30', 'n30 = 33');
  git('checkout', '-q', 'change');
  git('merge', '-q', '--no-edit', 'main');
  expect(check(first).status).toBe(0);
  git('checkout', '-q', 'main');
  edit('a.mjs', 'n25 = 25', 'n25 = 26');
  git('checkout', '-q', 'change');
  git('merge', '-q', '--no-edit', 'main');
  expect(check(first).status).toBe(1);
});

test.each([
  ['no verdict', (own) => own.replace(/^\*\*Reviewer.*$/m, ''), 'No reviewer has passed this yet'],
  ['a verdict to fix', (own) => own.replace('** pass', '** fix first'), 'No reviewer has passed'],
  ['an empty form', () => body('**Reviewed change:**', ''), 'No reviewer has passed this yet'],
  ['a pass for nothing', (own) => own.replace(/ [0-9a-f]{12}$/m, ''), "doesn't say for which"],
  ['a name in passing', (own) => own.replace(/([0-9a-f]{12})$/m, 'was $1'), "doesn't say for"],
  ['a pass elsewhere', (own) => own.replace('## Verification', '## Notes'), 'No reviewer'],
  ['a pass in a comment', (own) => `<!-- ${own} -->`, 'No reviewer has passed this yet'],
  ['no description', () => null, 'No reviewer has passed this yet'],
])('%s is red', (_, change, message) => {
  const text = change(body(line()));
  expect(check(text)).toEqual({ status: 1, out: expect.stringContaining(message) });
});

test.each([
  ['pass'],
  ['pass.'],
  ['**pass**, in two rounds'],
  ['Passed; they tried two pushes'],
  ['pass - no findings'],
  ['Pass (second round)'],
  ['pass after fixes'],
  ['pass, after three rounds. The first one said fix first, but it is closed'],
])('"%s" is a pass', (verdict) => {
  expect(check(body(line(), verdict)).status).toBe(0);
  expect(check(body(line(), verdict).replace("Reviewer's", 'Reviewer’s')).status).toBe(0);
  expect(check(body(line(), verdict).replaceAll('\n', '\r\n')).status).toBe(0);
});

test.each([
  ['pass once the two Major findings are fixed'],
  ['pass, or fix first'],
  ['pass pending'],
  ['Passed: no'],
  ['not a pass'],
  ['password'],
  ['pass, once the two findings are fixed'],
  ['pass, but fix the leak before merging'],
  ['pass, if CI is green'],
  ['pass; do not merge'],
  ["pass, but don't merge"],
  ['pass, fix-first'],
])('"%s" is none', (verdict) => {
  expect(check(body(line(), verdict)).out).toContain('No reviewer has passed this yet');
});

test('two verdicts, two lines or lines nobody sees are no pass', () => {
  const own = body(line());
  const verdict = "**Reviewer's verdict:** fix first. It leaks.\n";
  expect(check(own + verdict).out).toContain('more than once');
  expect(check(`${own}1. ${verdict}`).out).toContain('more than once');
  expect(check(`${own}### Reviewer's verdict: fix first\n`).out).toContain('more than once');
  expect(check(`${own}\n${line()}\n`).out).toContain('more than once');
  expect(check(own.replace('Ran it.', '```\nRan it.').concat('```\n')).status).toBe(1);
  expect(check(own.replace('Ran it.', '~~~\nRan it.')).status).toBe(1);
  expect(check(own.replace('Ran it.', '<!-- Ran it.')).status).toBe(1);
  for (const seen of ['```\nnpm test\n```\n<!-- a -->', '- ```sh\n  a\n  ```\n', '```x``` ran.']) {
    expect(check(own.replace('Ran it.', seen)).status).toBe(0);
  }
});

test("the reviewer's own git settings don't change the line", () => {
  fs.writeFileSync(path.join(dir, 'c.bin'), Buffer.from([0, 1, 2, 255, 10, 0]));
  fs.writeFileSync(path.join(dir, 'é.mjs'), `${numbers}\n\n`);
  git('add', '-A');
  git('commit', '-qm', 'x');
  edit('é.mjs', 'n30 = 30', 'n30 = 31');
  const before = line();
  for (const [name, value] of [
    ['diff.noprefix', 'true'],
    ['diff.mnemonicPrefix', 'true'],
    ['diff.suppressBlankEmpty', 'true'],
    ['diff.algorithm', 'histogram'],
    ['diff.interHunkContext', '9'],
    ['diff.relative', 'true'],
    ['color.ui', 'always'],
    ['core.quotePath', 'false'],
    ['core.compression', '9'],
    ['core.attributesFile', path.join(dir, '.git/attributes')],
  ]) {
    git('config', name, value);
  }
  fs.writeFileSync(path.join(dir, '.git/attributes'), '*.mjs -diff\n');
  expect(line()).toBe(before);
  const env = {
    GIT_DIFF_OPTS: '--unified=3',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_ICASE_PATHSPECS: '0',
  };
  expect(run(['--base', 'main'], env).out).toContain(before);
  expect(check(body(before)).status).toBe(0);
  fs.writeFileSync(path.join(dir, 'c.bin'), Buffer.from([0, 1, 3, 255, 10, 0]));
  git('commit', '-qam', 'x');
  expect(check(body(before)).status).toBe(1);
});

test('without --base it compares with main as GitHub has it', () => {
  git('update-ref', 'refs/remotes/origin/main', 'main');
  expect(run().out).toBe(`Compared with origin/main:\n${line()}\n`);
  git('checkout', '-qb', 'child');
  edit('b.mjs', 'n30 = 30', 'n30 = 31');
  expect(run(['--base', 'change']).out).not.toContain(run().out.split('\n')[1]);
});

test("Dependabot's own updates have no reviewer, and only its login counts", () => {
  expect(check('Bumps x.', 'dependabot[bot]').status).toBe(0);
  expect(check('Bumps x.', 'dependabot-fan').status).toBe(1);
});

test('a reviewer who has unsaved changes gets no line', () => {
  fs.writeFileSync(path.join(dir, 'a.mjs'), '');
  expect(run(['--base', 'main'])).toEqual({
    status: 1,
    out: expect.stringContaining('Commit first'),
  });
});

test('both forms ask for the pass and the change, and an empty form is no pass', () => {
  for (const form of ['pull_request_template.md', 'PULL_REQUEST_TEMPLATE/owner-review.md']) {
    const text = fs.readFileSync(path.join(root, '.github', form), 'utf8');
    expect(text).toMatch(/^\*\*Reviewer's verdict:\*\*\n[^]*^\*\*Reviewed change:\*\*$/m);
    expect(check(text).out).toContain('No reviewer has passed this yet');
    expect(
      check(
        text
          .replace('verdict:**\n', 'verdict:** pass\n')
          .replace(/change:\*\*$/m, line().slice(11)),
      ).status,
    ).toBe(0);
  }
});
