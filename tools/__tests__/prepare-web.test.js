const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare, HOSTS } = require('../release/prepare-web');
const { FAKE_ACCOUNT_CLIENT_MARKER } = require('../release/check-export');

const URL_VALUE = 'https://abcdefghijklmnop.supabase.co';
const ENV = {
  EXPO_PUBLIC_SUPABASE_URL: URL_VALUE,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
};

/** A web export like `expo export --platform web` with output "single" makes. */
function makeWeb({ js = `const u="${URL_VALUE}";`, base = '', index = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-web-'));
  const js1 = path.join(dir, '_expo/static/js/web');
  fs.mkdirSync(js1, { recursive: true });
  fs.writeFileSync(path.join(js1, 'entry-1.js'), js);
  if (index) {
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!DOCTYPE html><html><body><div id="root"></div><script src="${base}/_expo/static/js/web/entry-1.js" defer></script></body></html>`,
    );
  }
  return dir;
}

describe('prepare-web', () => {
  test('knows the three free static hosts', () => {
    expect(Object.keys(HOSTS).sort()).toEqual(['cloudflare-pages', 'github-pages', 'netlify']);
  });

  test('GitHub Pages: every path falls back to the app, and Jekyll leaves _expo alone', () => {
    const dir = makeWeb();
    const { findings, written } = prepare(dir, 'github-pages', ENV);
    expect(findings).toEqual([]);
    expect(written.sort()).toEqual(['.nojekyll', '404.html']);
    expect(fs.readFileSync(path.join(dir, '404.html'), 'utf8')).toBe(
      fs.readFileSync(path.join(dir, 'index.html'), 'utf8'),
    );
  });

  test('Netlify: one rewrite of every path to index.html', () => {
    const dir = makeWeb();
    expect(prepare(dir, 'netlify', ENV).written).toEqual(['_redirects']);
    expect(fs.readFileSync(path.join(dir, '_redirects'), 'utf8')).toBe('/*    /index.html   200\n');
  });

  test('Cloudflare Pages: no top-level 404.html, so it serves index.html for every path', () => {
    const dir = makeWeb();
    expect(prepare(dir, 'cloudflare-pages', ENV)).toEqual({ findings: [], written: [] });
    fs.writeFileSync(path.join(dir, '404.html'), 'x');
    expect(prepare(dir, 'cloudflare-pages', ENV).findings.join('\n')).toContain('404.html');
  });

  test('an unknown host or a missing export writes nothing', () => {
    const dir = makeWeb({ index: false });
    expect(prepare(makeWeb(), 'vercel', ENV).findings.join('\n')).toContain('unknown host');
    const res = prepare(dir, 'github-pages', ENV);
    expect(res.findings.join('\n')).toContain('index.html');
    expect(res.written).toEqual([]);
    expect(fs.existsSync(path.join(dir, '.nojekyll'))).toBe(false);
  });

  test.each([
    ['no Supabase URL', { ...ENV, EXPO_PUBLIC_SUPABASE_URL: '' }, 'EXPO_PUBLIC_SUPABASE_URL'],
    [
      'no publishable key',
      { ...ENV, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined },
      'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    ],
    [
      'the fake account flag',
      { ...ENV, EXPO_PUBLIC_FAKE_ACCOUNT: '1' },
      'EXPO_PUBLIC_FAKE_ACCOUNT',
    ],
  ])('refuses a deploy with %s (the app would have no gate)', (_name, env, word) => {
    const dir = makeWeb();
    const res = prepare(dir, 'netlify', env);
    expect(res.findings.join('\n')).toContain(word);
    expect(res.written).toEqual([]);
  });

  test('refuses an export that was made without the Supabase URL', () => {
    const res = prepare(makeWeb({ js: 'const u=null;' }), 'netlify', ENV);
    expect(res.findings.join('\n')).toContain('was not exported with EXPO_PUBLIC_SUPABASE_URL');
  });

  test('refuses an export that holds the fake account client', () => {
    const js = `const u="${URL_VALUE}";${FAKE_ACCOUNT_CLIENT_MARKER}`;
    expect(prepare(makeWeb({ js }), 'netlify', ENV).findings.join('\n')).toContain('fake account');
  });

  test('WEB_BASE_URL must match the base the export was made with', () => {
    const env = { ...ENV, WEB_BASE_URL: '/Creole-Community-App' };
    expect(
      prepare(makeWeb({ base: '/Creole-Community-App' }), 'github-pages', env).findings,
    ).toEqual([]);
    expect(prepare(makeWeb(), 'github-pages', env).findings.join('\n')).toContain('WEB_BASE_URL');
  });
});
