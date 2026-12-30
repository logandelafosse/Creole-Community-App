/**
 * Lint fixtures for the layer rules: each case is source text linted as if it lived at `file`.
 * `fails` names the rule that must report, or null when the code must pass.
 */
module.exports = [
  {
    name: 'downward import',
    file: 'packages/content/src/index.ts',
    code: "import '@kv/graph';",
    fails: null,
  },
  {
    name: 'upward import',
    file: 'packages/kernel/src/index.ts',
    code: "import '@kv/identity';",
    fails: 'layers/imports',
  },
  {
    name: 'same-layer import',
    file: 'packages/graph/src/index.ts',
    code: "import '@kv/moderation';",
    fails: 'layers/imports',
  },
  {
    name: 'deep import',
    file: 'packages/content/src/index.ts',
    code: "import '@kv/kernel/src/api';",
    fails: 'layers/imports',
  },
  {
    name: 'relative path into another package',
    file: 'packages/content/src/index.ts',
    code: "import '../../kernel/src/api';",
    fails: 'layers/imports',
  },
  {
    name: 'leaf imported by a module',
    file: 'packages/events/src/index.ts',
    code: "import '@kv/feed';",
    fails: 'layers/imports',
  },
  {
    name: 'leaf imported by an app',
    file: 'apps/mobile/app/index.tsx',
    code: "import '@kv/feed';",
    fails: null,
  },
  {
    name: 'unknown package import',
    file: 'apps/mobile/app/index.tsx',
    code: "import '@kv/nope';",
    fails: 'layers/imports',
  },
  {
    name: 'package missing from layers.json',
    file: 'packages/newmodule/src/index.ts',
    code: 'export {};',
    fails: 'layers/known-package',
  },
  {
    name: 'native entry from index tree',
    file: 'packages/content/src/index.ts',
    code: "import '@kv/graph/native';",
    fails: 'layers/imports',
  },
  {
    name: 'native entry from native tree',
    file: 'packages/content/src/native.ts',
    code: "import '@kv/graph/native';",
    fails: null,
  },
  {
    name: 'ui from native tree',
    file: 'packages/content/src/components/Card.tsx',
    code: "import '@kv/ui';",
    fails: null,
  },
  {
    name: 'ui from index tree',
    file: 'packages/content/src/index.ts',
    code: "import '@kv/ui';",
    fails: 'layers/imports',
  },
  {
    name: 'catalogs from a module',
    file: 'packages/identity/src/index.ts',
    code: "import '@kv/catalogs';",
    fails: 'layers/imports',
  },
  {
    name: 'catalogs from localization',
    file: 'packages/localization/src/index.ts',
    code: "import '@kv/catalogs';",
    fails: null,
  },
  {
    name: 'react-native in index tree',
    file: 'packages/content/src/index.ts',
    code: "import 'react-native';",
    fails: 'no-restricted-imports',
  },
  {
    name: 'react-native in native tree',
    file: 'packages/content/src/native.ts',
    code: "import 'react-native';",
    fails: null,
  },
  {
    name: 'expo-linking outside kernel',
    file: 'packages/identity/src/index.ts',
    code: "import 'expo-linking';",
    fails: 'no-restricted-imports',
  },
  {
    name: 'expo-linking in kernel',
    file: 'packages/kernel/src/links.ts',
    code: "import 'expo-linking';",
    fails: null,
  },
  {
    name: 'expo-web-browser outside identity',
    file: 'apps/mobile/app/index.tsx',
    code: "import 'expo-web-browser';",
    fails: 'no-restricted-imports',
  },
  ...[
    ['apps/mobile/src/post/PostDetail.tsx', 'no-restricted-imports'],
    ['apps/mobile/app/index.tsx', 'no-restricted-imports'],
    ['packages/sources/src/components/ArticlePreview.tsx', 'no-restricted-imports'],
    ['packages/library/src/components/ResourceDetail.tsx', 'no-restricted-imports'],
    ['apps/mobile/src/post/ArticlePage.tsx', null],
    ['apps/mobile/src/library/VideoPlayer.tsx', null],
  ].map(([file, fails]) => ({
    name: `the web view in ${file}`,
    file,
    code: "import 'react-native-webview';",
    fails,
  })),
  {
    name: 'expo-web-browser in identity',
    file: 'packages/identity/src/signIn.ts',
    code: "import 'expo-web-browser';",
    fails: null,
  },
];
