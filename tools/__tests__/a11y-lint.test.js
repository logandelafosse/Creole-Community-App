const path = require('node:path');
const { ESLint } = require('eslint');

const root = path.resolve(__dirname, '..', '..');

async function lint(file, code) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: require('../../eslint.config.js'),
  });
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return result.messages.map((m) => m.ruleId);
}

const bad = `import { Pressable } from 'react-native';
export const X = () => <Pressable accessibilityRole="buton" />;
`;

describe('accessibility lint', () => {
  test.each([
    'apps/mobile/app/x.tsx',
    'packages/ui/src/components/X.tsx',
    'packages/groups/src/components/X.tsx',
  ])('runs on %s', async (file) => {
    expect(await lint(file, bad)).toContain('react-native-a11y/has-valid-accessibility-role');
  });

  test('a valid role passes', async () => {
    const good = bad.replace('buton', 'button');
    expect(await lint('apps/mobile/app/x.tsx', good)).not.toContain(
      'react-native-a11y/has-valid-accessibility-role',
    );
  });
});
