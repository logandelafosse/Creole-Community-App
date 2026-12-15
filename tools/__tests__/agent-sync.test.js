const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

test('synced personas and skill stubs match .agents/', () => {
  // Exits non-zero, failing the test, when any generated file has drifted.
  execFileSync(process.execPath, ['.agents/scripts/sync-agents.mjs', '--check'], {
    cwd: root,
    stdio: 'pipe',
  });
});

test('opencode.json carries per-agent permissions only', () => {
  const text = fs.readFileSync(path.join(root, 'opencode.json'), 'utf8');
  const config = JSON.parse(text);
  expect(Object.keys(config).sort()).toEqual(['$schema', 'agent']);
  expect(text).not.toMatch(/0\.0\.0\.0|mdns|"server"/i);
});

test('each skill names the checks to run before it reports done', () => {
  const skillsDir = path.join(root, '.agents/skills');
  const skills = fs.readdirSync(skillsDir);
  expect(skills.length).toBeGreaterThanOrEqual(5);
  for (const skill of skills) {
    const text = fs.readFileSync(path.join(skillsDir, skill, 'SKILL.md'), 'utf8');
    expect(text).toMatch(/## Before reporting done\n\n.*`npm run [a-z:-]+`/);
  }
});
