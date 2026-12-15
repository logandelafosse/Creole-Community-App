const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveFile, serve } = require('../ui-evidence/serve');
const { fileName, describe: describeScreen } = require('../ui-evidence/capture');
const routes = require('../ui-evidence/routes.json');

const root = path.resolve(__dirname, '..', '..');

describe('UI evidence screenshots', () => {
  let dist;
  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-web-'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>');
    fs.mkdirSync(path.join(dist, '_expo'));
    fs.writeFileSync(path.join(dist, '_expo', 'app.js'), '1');
  });

  test('serves files and falls back to index.html for routes', () => {
    expect(resolveFile(dist, '/_expo/app.js')).toBe(path.join(dist, '_expo', 'app.js'));
    expect(resolveFile(dist, '/home')).toBe(path.join(dist, 'index.html'));
    expect(resolveFile(dist, '/../../etc/passwd')).toBeNull();
  });

  test('the server answers on localhost only', async () => {
    const server = await serve(dist);
    expect(server.address().address).toBe('127.0.0.1');
    server.close();
  });

  test('file names are stable and unique per route and scheme', () => {
    expect(fileName('/home', 'light')).toBe('home.light.png');
    expect(fileName('/post/1', 'dark')).toBe('post-1.dark.png');
    const names = routes.routes.flatMap((r) => routes.colorSchemes.map((s) => fileName(r, s)));
    expect(new Set(names).size).toBe(names.length);
  });

  test('each screen is summarised in one line, as an annotation in CI', () => {
    const prev = process.env.GITHUB_ACTIONS;
    delete process.env.GITHUB_ACTIONS;
    expect(describeScreen('/home', 'dark', 'Home\n\n Events', false)).toBe(
      '/home (dark): Home Events',
    );
    process.env.GITHUB_ACTIONS = 'true';
    expect(describeScreen('/news', 'light', 'News', true)).toBe(
      '::notice title=UI /news light::/news (light) [overflows horizontally]: News',
    );
    if (prev === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = prev;
  });

  test('CI captures and uploads the screenshots', () => {
    const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    const build = ci.slice(ci.indexOf('\n  build:'), ci.indexOf('\n  secrets:'));
    expect(build).toContain('node tools/ui-evidence/capture.js');
    expect(build).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}/);
    expect(build).toContain('name: ui-screenshots');
  });
});
