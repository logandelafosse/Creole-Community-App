const path = require('node:path');
const { ESLint } = require('eslint');

const cases = require('../lint-fixtures/layer-cases');

const root = path.resolve(__dirname, '..', '..');
// Load the config directly: Jest cannot run ESLint's dynamic import of the config file.
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: require('../../eslint.config.js'),
});

describe('layer rules', () => {
  test.each(cases)('$name', async ({ file, code, fails }) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    // Fixtures name packages that may not be installed; resolution is not what they test.
    const ruleIds = result.messages
      .filter((m) => m.severity === 2 && m.ruleId !== 'import/no-unresolved')
      .map((m) => m.ruleId);
    if (fails) {
      expect(ruleIds).toContain(fails);
    } else {
      expect(ruleIds).toEqual([]);
    }
  });
});

test('docs/architecture/layers.md matches layers.json', () => {
  const fs = require('node:fs');
  const { render } = require('../gen-layers-doc');
  const current = fs.readFileSync(path.join(root, 'docs/architecture/layers.md'), 'utf8');
  expect(current).toBe(render());
});
