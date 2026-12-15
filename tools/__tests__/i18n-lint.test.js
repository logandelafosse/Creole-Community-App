const path = require('node:path');
const { ESLint } = require('eslint');

const root = path.resolve(__dirname, '..', '..');
const RULE = 'i18next/no-literal-string';

async function lint(file, code) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: require('../../eslint.config.js'),
  });
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return result.messages.map((m) => m.ruleId);
}

const screen = 'apps/mobile/app/(tabs)/home.tsx';

describe('no literal strings in JSX', () => {
  test.each([
    [
      'a text child',
      "import { Text } from 'react-native';\nexport const Greeting = () => <Text>Hello</Text>;\n",
    ],
    [
      'a title prop',
      'declare const Card: any;\nexport const Greeting = () => <Card title="Hello" />;\n',
    ],
    [
      'a label prop',
      'declare const Button: any;\nexport const Greeting = () => <Button label="Go" />;\n',
    ],
    [
      'a placeholder prop',
      'declare const F: any;\nexport const Greeting = () => <F placeholder="Name" />;\n',
    ],
  ])('%s with literal text fails in a screen', async (_name, code) => {
    expect(await lint(screen, code)).toContain(RULE);
  });

  test('a module component is checked too', async () => {
    const code =
      "import { Text } from 'react-native';\nexport const Greeting = () => <Text>Hi</Text>;\n";
    expect(await lint('packages/groups/src/components/X.tsx', code)).toContain(RULE);
  });

  test('text from t() passes', async () => {
    const code =
      "import { t } from '@kv/localization';\ndeclare const Card: any;\nexport const Greeting = () => <Card title={t('tabs.home')} variant=\"secondary\" />;\n";
    expect(await lint(screen, code)).not.toContain(RULE);
  });

  test('a key passed to term() passes', async () => {
    const code =
      "import { term } from '@kv/localization';\ndeclare const Card: any;\nexport const Greeting = () => <Card title={term('tabs.home')} />;\n";
    expect(await lint(screen, code)).not.toContain(RULE);
  });

  test('tests may use literal text', async () => {
    const code =
      "import { Text } from 'react-native';\nexport const Greeting = () => <Text>Hi</Text>;\n";
    expect(await lint('apps/mobile/__tests__/x.test.tsx', code)).not.toContain(RULE);
  });
});
