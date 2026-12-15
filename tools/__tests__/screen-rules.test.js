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

describe('screen rules', () => {
  test.each([
    "import { createClient } from '@supabase/supabase-js';\nexport const c = createClient;\n",
    "import * as Linking from 'expo-linking';\nexport const l = Linking;\n",
    "import * as WebBrowser from 'expo-web-browser';\nexport const w = WebBrowser;\n",
  ])('a screen may not import %s', async (code) => {
    expect(await lint('apps/mobile/app/(tabs)/home.tsx', code)).toContain('no-restricted-imports');
  });

  test('a screen may import a module', async () => {
    const code = "import { cn } from '@kv/ui';\nexport const x = cn;\n";
    expect(await lint('apps/mobile/app/(tabs)/home.tsx', code)).not.toContain(
      'no-restricted-imports',
    );
  });
});
