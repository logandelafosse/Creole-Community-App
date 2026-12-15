// ESLint flat config. Layer and boundary rules are added from docs/architecture/layers.json.
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: [
      '**/node_modules/**',
      '**/.expo/**',
      '**/dist/**',
      '**/coverage/**',
      '**/expo-env.d.ts',
    ],
  },
]);
