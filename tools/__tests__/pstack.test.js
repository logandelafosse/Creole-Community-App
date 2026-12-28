// pstack's playbooks tell coding agents what to do (docs/agents/pstack.md), so its version
// moves only with the owner's yes, and an update that rewrites a step this repo changes is seen.
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const pin = JSON.parse(read('.agents/pstack.json'));
const modeDir = 'node_modules/open-pstack/plugin/skills/poteto-mode';
const addOns = fs.readdirSync(path.join(root, '.agents/playbooks')).sort();

const check = (dir) =>
  spawnSync('node', [path.join(root, modeDir, 'scripts/check-playbooks.mjs'), dir], {
    encoding: 'utf8',
    env: { ...process.env, HOME: dir, USERPROFILE: dir },
  });

/** One hash for every file agents can read in the package: its path and its bytes, in order. */
function contentHash(dir) {
  const files = fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .map((file) => file.split(path.sep).join('/'))
    .sort();
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(dir, file));
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
}

test('the installed pstack is the version and the files the owner agreed to', () => {
  const locked = JSON.parse(read('package-lock.json')).packages[`node_modules/${pin.package}`];
  const installed = path.join(root, 'node_modules', pin.package);
  expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect({
    package: pin.package,
    version: locked.version,
    integrity: locked.integrity,
    contents: contentHash(path.join(installed, 'plugin')),
  }).toEqual(pin);
  expect(JSON.parse(read('package.json')).devDependencies[pin.package]).toBe(pin.version);
  expect(JSON.parse(read(`node_modules/${pin.package}/package.json`)).version).toBe(pin.version);
});

test("every add-on quotes steps that this version's playbooks have", () => {
  const { status, stderr } = check(root);
  expect(stderr).toBe('');
  expect(status).toBe(0);
});

test('the check fails when a playbook no longer has a quoted step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pstack-'));
  try {
    fs.mkdirSync(path.join(dir, '.agents/playbooks'), { recursive: true });
    const text = read('.agents/playbooks/bug-fix.md');
    const changed = text.replace('"Verify on the same surface"', '"Verify on another surface"');
    expect(changed).not.toBe(text);
    fs.writeFileSync(path.join(dir, '.agents/playbooks/bug-fix.md'), changed);
    const { status, stderr } = check(dir);
    expect(status).toBe(1);
    expect(stderr).toContain('Verify on another surface');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AGENTS.md sends each kind of work to a playbook that exists, with its add-on', () => {
  const section = read('AGENTS.md').split('### Playbooks')[1].split('\n### ')[0];
  const rows = [
    ...section.matchAll(
      /^\| [^|]+ \| (?:`([\w-]+\.md)`|none in pstack) \| (?:`([\w-]+\.md)` )?\|$/gm,
    ),
  ];
  // Every line but the header and the rule under it, so a row nobody can read isn't skipped.
  expect(rows).toHaveLength(section.match(/^\s*\|/gm).length - 2);
  for (const [, playbook, addOn] of rows) {
    if (!playbook) {
      // This repo's own playbook: it replaces nothing in pstack, so it extends nothing.
      expect(fs.existsSync(path.join(root, modeDir, 'playbooks', addOn))).toBe(false);
      expect(read(`.agents/playbooks/${addOn}`)).not.toMatch(/^extends:/m);
      continue;
    }
    expect(fs.existsSync(path.join(root, modeDir, 'playbooks', playbook))).toBe(true);
    if (addOn) {
      expect(addOn).toBe(playbook);
      const base = addOn.replace(/\.md$/, '');
      expect(read(`.agents/playbooks/${addOn}`)).toMatch(new RegExp(`^extends: ${base}$`, 'm'));
    }
  }
  expect(
    rows
      .map(([, , addOn]) => addOn)
      .filter(Boolean)
      .sort(),
  ).toEqual(addOns);
});
