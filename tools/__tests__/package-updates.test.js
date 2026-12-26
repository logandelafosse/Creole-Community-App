// New package code arrives on purpose: updates wait a week, a package's install
// script never runs, and the tools fetched when they are used name one version
// (docs/contributing.md, "Dependencies").
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
// js-yaml comes with ESLint's config loader (package-lock: node_modules/js-yaml).
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const readJson = (file) => JSON.parse(read(file));

test('every Dependabot entry waits a week before it offers a release', () => {
  const { updates } = yaml.load(read('.github/dependabot.yml'));
  expect(updates.length).toBeGreaterThan(0);
  for (const entry of updates) expect(entry.cooldown).toEqual({ 'default-days': 7 });
});

test('npm runs no install script in this repo', () => {
  expect(read('.npmrc').split('\n')).toContain('ignore-scripts=true');
});

test('every package with an install script is known not to need it', () => {
  const { packages } = readJson('package-lock.json');
  const scripted = Object.entries(packages)
    .filter(([, entry]) => entry.hasInstallScript)
    .map(([where]) => where.split('node_modules/').at(-1));
  const refused = Object.fromEntries([...new Set(scripted)].map((name) => [name, false]));
  expect(readJson('package.json').allowScripts).toEqual(refused);
});

test('the app commands run one version of eas-cli', () => {
  const lib = path.join(root, 'tools/app/app-lib.mjs').replaceAll('\\', '/');
  const print = `import { EAS_CLI } from 'file://${lib}'; process.stdout.write(EAS_CLI)`;
  const pinned = execFileSync('node', ['--input-type=module', '-e', print], { encoding: 'utf8' });
  expect(pinned).toMatch(/^eas-cli@\d+\.\d+\.\d+$/);
  expect(read('tools/app/app.mjs')).not.toContain('eas-cli@');
});

test('deno.lock holds what deno.json imports', () => {
  const { imports, ...config } = readJson('supabase/functions/deno.json');
  // Without a "lock" setting, Deno reads the deno.lock beside deno.json.
  expect(config).not.toHaveProperty('lock');
  const { workspace } = readJson('supabase/functions/deno.lock');
  expect([...workspace.dependencies].sort()).toEqual(Object.values(imports).sort());
});
