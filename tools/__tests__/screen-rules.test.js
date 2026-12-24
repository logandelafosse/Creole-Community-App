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

describe('table write rule', () => {
  test.each(['insert({ a: 1 })', 'update({ a: 1 })', 'upsert({ a: 1 })', 'delete()'])(
    '.from(...).%s is an error in modules',
    async (call) => {
      const code = `declare const db: any;\nexport const run = () => db.from('things').${call};\n`;
      expect(await lint('packages/kernel/src/example.ts', code)).toContain('no-restricted-syntax');
    },
  );

  test('a view read and an RPC are fine', async () => {
    const code =
      "declare const db: any;\nexport const a = () => db.from('feed').select('*');\nexport const b = () => db.rpc('create_post', {});\n";
    expect(await lint('packages/kernel/src/example.ts', code)).not.toContain(
      'no-restricted-syntax',
    );
  });
});

describe('storage rule', () => {
  const code =
    "declare const client: any;\nexport const up = () => client.storage.upload('media', 'a', null, 'image/jpeg');\n";

  test.each(['packages/actors/src/example.ts', 'apps/mobile/src/example.ts'])(
    'only media touches Storage (%s)',
    async (file) => {
      expect(await lint(file, code)).toContain('no-restricted-syntax');
    },
  );

  test('media and kernel may', async () => {
    expect(await lint('packages/media/src/example.ts', code)).not.toContain('no-restricted-syntax');
    expect(await lint('packages/kernel/src/example.ts', code)).not.toContain(
      'no-restricted-syntax',
    );
  });

  test('the table write rule still applies alongside it', async () => {
    const write = "declare const db: any;\nexport const run = () => db.from('t').insert({});\n";
    expect(await lint('packages/actors/src/example.ts', write)).toContain('no-restricted-syntax');
  });
});

describe('package require inside try', () => {
  const lazy = (load) =>
    `export async function read() {\n  try {\n    return ${load};\n  } catch {\n    return null;\n  }\n}\n`;
  const files = [
    'packages/events/src/components/example.ts',
    'packages/kernel/src/native.ts',
    'packages/media/src/native.ts',
    'apps/mobile/src/example.ts',
  ];

  test.each(files)('is an error, since the catch never sees the failure (%s)', async (file) => {
    expect(await lint(file, lazy("require('expo-calendar/legacy')"))).toContain(
      'no-restricted-syntax',
    );
    expect(await lint(file, lazy("await import('expo-calendar/legacy')"))).toContain(
      'no-restricted-syntax',
    );
  });

  test('a require after hasNativeModule, outside the try, is fine', async () => {
    const code = [
      'declare const hasNativeModule: (name: string) => boolean;',
      'export async function read() {',
      "  if (!hasNativeModule('ExpoCalendar')) return null;",
      "  const calendar = require('expo-calendar/legacy') as typeof import('expo-calendar/legacy');",
      '  try {',
      '    return await calendar.getCalendarPermissionsAsync();',
      '  } catch {',
      '    return null;',
      '  }',
      '}',
      '',
    ].join('\n');
    expect(await lint(files[0], code)).not.toContain('no-restricted-syntax');
  });

  test("the app's own files and tests are left alone", async () => {
    expect(await lint(files[3], lazy("require('./fakeAccount')"))).not.toContain(
      'no-restricted-syntax',
    );
    expect(
      await lint('packages/events/src/__tests__/example.test.ts', lazy("require('react-native')")),
    ).not.toContain('no-restricted-syntax');
  });
});
