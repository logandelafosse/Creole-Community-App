// Exports the app bundle for each platform in turn; any failure exits non-zero
// and names the platform. Run from apps/mobile (npm run build at the root).
const { spawnSync } = require('node:child_process');

const platforms = ['android', 'ios', 'web'];

// On the web the app config (APP_VARIANT, WEB_BASE_URL) is written into the
// bundle when Metro transforms expo-constants, and Metro's cache doesn't notice
// that those changed. Without --clear, a live site built after a dev one would
// still be the dev version.
const extra = { web: ['--clear'] };

for (const platform of platforms) {
  console.log(`\n== expo export: ${platform} ==`);
  const result = spawnSync(
    'npx',
    [
      'expo',
      'export',
      '--platform',
      platform,
      '--output-dir',
      `dist/${platform}`,
      ...(extra[platform] ?? []),
    ],
    { stdio: 'inherit', env: { ...process.env, EXPO_NO_TELEMETRY: '1' } },
  );
  if (result.status !== 0) {
    console.error(`\nexpo export failed for ${platform}`);
    process.exit(result.status ?? 1);
  }
}
console.log('\nAll platform exports succeeded.');
