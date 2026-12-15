// Exports the app bundle for each platform in turn; any failure exits non-zero
// and names the platform. Run from apps/mobile (npm run build at the root).
const { spawnSync } = require('node:child_process');

const platforms = ['android', 'ios', 'web'];

for (const platform of platforms) {
  console.log(`\n== expo export: ${platform} ==`);
  const result = spawnSync(
    'npx',
    ['expo', 'export', '--platform', platform, '--output-dir', `dist/${platform}`],
    { stdio: 'inherit', env: { ...process.env, EXPO_NO_TELEMETRY: '1' } },
  );
  if (result.status !== 0) {
    console.error(`\nexpo export failed for ${platform}`);
    process.exit(result.status ?? 1);
  }
}
console.log('\nAll platform exports succeeded.');
