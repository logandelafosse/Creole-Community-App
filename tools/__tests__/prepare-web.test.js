const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare, main, HOSTS } = require('../release/prepare-web');
const { FAKE_ACCOUNT_CLIENT_MARKER } = require('../release/check-export');

const URL_VALUE = 'https://abcdefghijklmnop.supabase.co';
const KEY_VALUE = 'sb_publishable_test';
const ENV = {
  EXPO_PUBLIC_SUPABASE_URL: URL_VALUE,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY_VALUE,
  APP_VARIANT: 'production',
};

/** The app config as Metro writes it into a web bundle: JSON inside a string. */
const configIn = (variant) =>
  `m="{\\"slug\\":\\"nouzot\\",\\"extra\\":{\\"variant\\":\\"${variant}\\"}}";`;

/** A web export like `expo export --platform web` with output "single" makes. */
function makeWeb({
  variant = 'production',
  js = `const u="${URL_VALUE}",k="${KEY_VALUE}";${configIn(variant)}`,
  base = '',
  index = true,
} = {}) {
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
    expect(prepare(dir, 'cloudflare-pages', ENV)).toEqual({
      findings: [],
      warnings: [],
      written: [],
    });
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
    const res = prepare(makeWeb({ js: `const k="${KEY_VALUE}";` }), 'netlify', ENV);
    expect(res.findings.join('\n')).toContain('was not exported with EXPO_PUBLIC_SUPABASE_URL');
  });

  test('refuses an export that was made without this publishable key', () => {
    const res = prepare(makeWeb({ js: `const u="${URL_VALUE}";` }), 'netlify', ENV);
    expect(res.findings.join('\n')).toContain(
      'was not exported with EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    );
    expect(res.written).toEqual([]);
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

  test('WEB_BASE_URL is trimmed, as app.config.ts trims it', () => {
    const env = { ...ENV, WEB_BASE_URL: ' /Creole-Community-App\n' };
    expect(
      prepare(makeWeb({ base: '/Creole-Community-App' }), 'github-pages', env).findings,
    ).toEqual([]);
  });

  test.each(['cloudflare-pages', 'netlify'])(
    '%s serves at the root, so a WEB_BASE_URL is refused',
    (host) => {
      const env = { ...ENV, WEB_BASE_URL: '/Creole-Community-App' };
      const res = prepare(makeWeb({ base: '/Creole-Community-App' }), host, env);
      expect(res.findings.join('\n')).toContain('unset WEB_BASE_URL');
      expect(res.written).toEqual([]);
    },
  );

  test('GitHub Pages with no base path warns about project sites, and still prepares', () => {
    const res = prepare(makeWeb(), 'github-pages', ENV);
    expect(res.findings).toEqual([]);
    expect(res.warnings.join('\n')).toContain('WEB_BASE_URL=/<repo>');
    const env = { ...ENV, WEB_BASE_URL: '/Creole-Community-App' };
    expect(
      prepare(makeWeb({ base: '/Creole-Community-App' }), 'github-pages', env).warnings,
    ).toEqual([]);
  });

  test.each([undefined, 'development'])('APP_VARIANT %s warns that the site is marked dev', (v) => {
    const res = prepare(makeWeb({ variant: 'development' }), 'netlify', { ...ENV, APP_VARIANT: v });
    expect(res.findings).toEqual([]);
    expect(res.warnings.join('\n')).toContain('APP_VARIANT=production');
    expect(prepare(makeWeb(), 'netlify', ENV).warnings).toEqual([]);
  });

  // Metro's cache can keep the last export's config (tools/export-all.js).
  test.each([
    ['a dev export for the live site', 'development', 'production'],
    ['a live export for the dev site', 'production', 'development'],
  ])('%s is refused', (_what, variant, wanted) => {
    const dir = makeWeb({ variant });
    const res = prepare(dir, 'netlify', { ...ENV, APP_VARIANT: wanted });
    expect(res.findings.join('\n')).toContain(`${variant} version`);
    expect(res.written).toEqual([]);
  });

  test('a link already at 404.html is replaced, not followed', () => {
    const dir = makeWeb();
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kv-out-')), 'keep.txt');
    fs.writeFileSync(outside, 'keep');
    fs.symlinkSync(outside, path.join(dir, '404.html'));
    fs.symlinkSync(outside, path.join(dir, '.nojekyll'));
    expect(prepare(dir, 'github-pages', ENV).findings).toEqual([]);
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep');
    expect(fs.lstatSync(path.join(dir, '404.html')).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(path.join(dir, '.nojekyll')).isSymbolicLink()).toBe(false);
  });

  describe('command line', () => {
    let err;
    beforeEach(() => {
      err = jest.spyOn(console, 'error').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    test('--dist with no value is an error, and nothing is written', () => {
      expect(main(['--host', 'netlify', '--dist'], ENV)).toBe(1);
      expect(main(['--dist', '--host', 'netlify'], ENV)).toBe(1);
      expect(err.mock.calls.join('\n')).toContain('--dist needs a value');
    });

    test('a good export with --dist is prepared', () => {
      const dir = makeWeb();
      expect(main(['--host', 'netlify', '--dist', dir], ENV)).toBe(0);
      expect(fs.existsSync(path.join(dir, '_redirects'))).toBe(true);
    });

    test('the GitHub Pages warning is printed', () => {
      expect(main(['--host', 'github-pages', '--dist', makeWeb()], ENV)).toBe(0);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('WEB_BASE_URL=/<repo>'));
    });
  });
});
