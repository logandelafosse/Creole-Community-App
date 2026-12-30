// ESLint flat config. Layer rules come from docs/architecture/layers.json (tools/eslint-plugin-layers).
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const globals = require('globals');
const a11y = require('eslint-plugin-react-native-a11y');
// The plugin's index loads its rules with requireindex, which finds none under Jest
// (the rule tests lint through this config). Load the one rule directly.
const i18next = {
  rules: { 'no-literal-string': require('eslint-plugin-i18next/lib/rules/no-literal-string') },
};
const layers = require('./tools/eslint-plugin-layers');
const tests = require('./tools/eslint-plugin-tests');

const NATIVE_TREES = [
  'packages/*/src/native.ts',
  'packages/*/src/native.tsx',
  'packages/*/src/components/**',
];

/** JSX props that hold text people read (full-match patterns). */
const TEXT_PROPS = [
  'title',
  'body',
  'text',
  'label',
  '[a-z]+Label',
  'description',
  'message',
  'placeholder',
  'accessibilityHint',
];

// React Native's own hook knows only the browser's setting on the web, so an
// icon would keep the other mode's colour when Settings says light or dark.
const phoneScheme = {
  name: 'react-native',
  importNames: ['useColorScheme'],
  message: 'Use useColorScheme from @kv/ui/native: it follows the light or dark choice.',
};

const webView = {
  name: 'react-native-webview',
  message:
    "Only two files show a web page in the app: apps/mobile/src/post/ArticlePage.tsx (a publisher's article) and apps/mobile/src/library/PlayerFrame.tsx (YouTube's and Spotify's players). Other links open with openExternal.",
};

const restricted = (paths, ownsWebView = false) => ({
  'no-restricted-imports': [
    'error',
    { paths: [phoneScheme, ...(ownsWebView ? [] : [webView]), ...paths], patterns: [] },
  ],
});

const reactNative = {
  name: 'react-native',
  message:
    'React Native belongs in apps/*, packages/ui, and a module native tree (src/native.ts, src/components/).',
};
const expoLinking = {
  name: 'expo-linking',
  message: 'Only kernel opens links (kernel.openExternal).',
};
const webBrowser = {
  name: 'expo-web-browser',
  message: 'Only identity uses expo-web-browser (sign-in).',
};

const tableWrites = {
  selector:
    "CallExpression[callee.property.name=/^(insert|update|upsert|delete)$/][callee.object.type='CallExpression'][callee.object.callee.property.name='from']",
  message: 'No table writes from the client. Call a write RPC in the api schema.',
};
const storageUse = {
  selector: "MemberExpression[property.name='storage'][parent.type='MemberExpression']",
  message: 'Only @kv/media uses Storage. Upload and link photos through @kv/media.',
};
// A package may need native code this build lacks (Expo Go, an older build).
// Metro reports a require that fails from a press or an effect as fatal, and
// the catch never runs.
const requireInTry = [
  "CallExpression[callee.name='require'][arguments.0.value=/^@?\\w/]",
  'ImportExpression[source.value=/^@?\\w/]',
].map((load) => ({
  selector: `TryStatement > BlockStatement.block ${load}`,
  message:
    'try/catch does not catch a package that fails to load. Ask hasNativeModule() from @kv/kernel/native first, and load it outside the try.',
}));
const rawColour = {
  selector: 'Literal[value=/#[0-9A-Fa-f]{3}(?:[0-9A-Fa-f]{3})?(?:[0-9A-Fa-f]{2})?\\b/]',
  message:
    'No raw colours. Use a token class (bg-card, text-foreground) or color() from @kv/ui; see docs/design/README.md.',
};

module.exports = defineConfig([
  expoConfig,
  {
    ignores: [
      '**/node_modules/**',
      '**/.expo/**',
      '**/dist/**',
      '**/coverage/**',
      '**/expo-env.d.ts',
      'packages/kernel/src/database.types.ts',
      // Deno code: deno lint runs in the functions CI job.
      'supabase/functions/**',
    ],
  },
  {
    files: [
      'tools/**/*.{js,mjs,cjs}',
      'scripts/**/*.{js,mjs,cjs}',
      '.agents/**/*.{js,mjs,cjs}',
      '*.{js,cjs,mjs}',
    ],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
    // Node scripts read env vars by name; the Expo inlining rule is for app code.
    rules: { 'expo/no-dynamic-env-var': 'off' },
  },
  {
    files: ['apps/**/*.{ts,tsx,js}', 'packages/**/*.{ts,tsx,js}'],
    // Build config (Babel, Metro, Tailwind, Jest) is not app code.
    ignores: ['**/*.config.js'],
    plugins: { layers },
    rules: {
      'layers/imports': 'error',
      'layers/known-package': 'error',
    },
  },
  // Assertions that can't fail.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    plugins: { tests },
    rules: { 'tests/no-assert-after-unmount': 'error' },
  },
  // Platform split: module index trees are platform-neutral.
  {
    files: ['packages/**/*.{ts,tsx}'],
    ignores: ['packages/ui/**', ...NATIVE_TREES],
    rules: restricted([reactNative, expoLinking, webBrowser]),
  },
  {
    files: NATIVE_TREES,
    rules: restricted([expoLinking, webBrowser]),
  },
  // Device APIs have one owner each.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    rules: restricted([expoLinking, webBrowser]),
  },
  {
    files: ['apps/mobile/src/post/ArticlePage.tsx', 'apps/mobile/src/library/PlayerFrame.tsx'],
    rules: restricted([expoLinking, webBrowser], true),
  },
  {
    files: ['packages/kernel/**/*.{ts,tsx}'],
    ignores: [
      'packages/kernel/src/native.ts',
      'packages/kernel/src/native.tsx',
      'packages/kernel/src/components/**',
    ],
    rules: restricted([reactNative, webBrowser]),
  },
  {
    files: [
      'packages/kernel/src/native.ts',
      'packages/kernel/src/native.tsx',
      'packages/kernel/src/components/**',
    ],
    rules: restricted([webBrowser]),
  },
  {
    files: ['packages/identity/**/*.{ts,tsx}'],
    ignores: [
      'packages/identity/src/native.ts',
      'packages/identity/src/native.tsx',
      'packages/identity/src/components/**',
    ],
    rules: restricted([reactNative, expoLinking]),
  },
  {
    files: [
      'packages/identity/src/native.ts',
      'packages/identity/src/native.tsx',
      'packages/identity/src/components/**',
    ],
    rules: restricted([expoLinking]),
  },
  // The app's "@/..." alias (apps/mobile/tsconfig.json paths).
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    settings: {
      'import/resolver': {
        typescript: { project: 'apps/mobile/tsconfig.json' },
        node: { extensions: ['.js', '.jsx', '.ts', '.tsx', '.d.ts'] },
      },
    },
  },
  // Writes go through api RPCs: `.from(x).insert/update/upsert/delete` is an error.
  {
    files: ['apps/**/*.{ts,tsx,js}', 'packages/**/*.{ts,tsx,js}'],
    rules: { 'no-restricted-syntax': ['error', tableWrites] },
  },
  // Storage has one owner: media (kernel provides it). Others keep a media id.
  {
    files: ['apps/**/*.{ts,tsx,js}', 'packages/**/*.{ts,tsx,js}'],
    ignores: ['packages/media/**', 'packages/kernel/**'],
    rules: { 'no-restricted-syntax': ['error', tableWrites, storageUse] },
  },
  // Colours come from the design tokens (docs/design/README.md), not hex
  // literals. Tests may use any value.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', 'packages/media/**', 'packages/kernel/**'],
    rules: {
      'no-restricted-syntax': ['error', tableWrites, storageUse, rawColour, ...requireInTry],
    },
  },
  {
    files: ['packages/media/src/**/*.{ts,tsx}', 'packages/kernel/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**'],
    rules: { 'no-restricted-syntax': ['error', tableWrites, rawColour, ...requireInTry] },
  },
  // Screen rule: a route file calls modules and ui, never Supabase directly.
  {
    files: ['apps/mobile/app/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [phoneScheme, webView, expoLinking, webBrowser],
          patterns: [
            {
              group: ['@supabase/*', '**/supabase', '**/supabase/*'],
              message: 'Screens never call Supabase. Call one module function from @kv/<module>.',
            },
          ],
        },
      ],
    },
  },
  // Text shown to people comes from the catalog (t() or <Term/>), never a literal.
  {
    files: ['apps/**/*.tsx', 'packages/*/src/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'jsx-only',
          'jsx-attributes': { include: TEXT_PROPS },
          // Keys passed to these are catalog keys, not shown text.
          callees: { exclude: ['i18n(ext)?', 't', 'term', 'errorText', 'require'] },
          message:
            'Shown text comes from the catalog: use term(), <Term> or t() from @kv/localization.',
        },
      ],
    },
  },
  // Accessibility: every screen and component tree, native and web.
  {
    files: [
      'apps/**/*.{ts,tsx}',
      'packages/ui/**/*.{ts,tsx}',
      ...NATIVE_TREES.map((p) => (p.endsWith('**') ? `${p}/*.{ts,tsx}` : p)),
    ],
    plugins: { 'react-native-a11y': a11y },
    rules: {
      ...a11y.configs.ios.rules,
      ...a11y.configs.android.rules,
      // Hints are optional: a clear label is enough for most controls.
      'react-native-a11y/has-accessibility-hint': 'off',
    },
  },
]);
