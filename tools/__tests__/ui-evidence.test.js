const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveFile, serve } = require('../ui-evidence/serve');
const { fileName, describe: describeScreen, notice } = require('../ui-evidence/capture');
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

  test('each screen is summarised in one line', () => {
    expect(describeScreen('/home', 'dark', 'Home\n\n Events', false)).toBe(
      '/home (dark): Home Events',
    );
    expect(describeScreen('/news', 'light', 'News', true)).toBe(
      '/news (light) [overflows horizontally]: News',
    );
  });

  test('CI gets one annotation per colour scheme, so no screen is cut off', () => {
    expect(notice('dark', ['/a (dark): 100% done', '/b (dark): B'])).toBe(
      '::notice title=UI screens dark::/a (dark): 100%25 done%0A/b (dark): B',
    );
  });

  test('CI captures and uploads the screenshots', () => {
    const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    const build = ci.slice(ci.indexOf('\n  build:'), ci.indexOf('\n  secrets:'));
    expect(build).toContain('node tools/ui-evidence/capture.js');
    expect(build).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}/);
    expect(build).toContain('name: ui-screenshots');
  });
});

describe('before and after screenshots for a PR', () => {
  const {
    SCREENS,
    LANGUAGES,
    languageButton,
    pickScreens,
    shotName,
    markdown,
    evidenceUrl,
  } = require('../ui-evidence/compare');
  const fakeAccount = fs.readFileSync(path.join(root, 'apps/mobile/src/fakeAccount.ts'), 'utf8');

  test('screens default to all of them, and an unknown name fails', () => {
    expect(pickScreens([])).toEqual(Object.keys(SCREENS));
    expect(pickScreens(['home', 'chat'])).toEqual(['home', 'chat']);
    expect(() => pickScreens(['nope'])).toThrow('Unknown screen: nope');
    // A language after a dash opens the screen with the app in it.
    expect(pickScreens(['news-lou'])).toEqual(['news-lou']);
    expect(() => pickScreens(['news-xx'])).toThrow('Unknown screen: news-xx');
    expect(() => pickScreens(['news-lou-junk'])).toThrow('Unknown screen: news-lou-junk');
  });

  test('each language has one button, in English and once every name says it is shown in English', () => {
    const { language, term } = require('../../packages/catalogs/en.json');
    for (const [code, name] of Object.entries(LANGUAGES)) {
      expect(name).toBe(language[code]);
      const { name: button } = languageButton(name);
      const names = Object.values(LANGUAGES);
      // As shownLabel (@kv/localization) writes them.
      const marked = names.map((n) => `${n}. ${term.unchecked}`);
      expect(names.filter((n) => button.test(n))).toEqual([name]);
      expect(marked.filter((n) => button.test(n))).toEqual([`${name}. ${term.unchecked}`]);
    }
  });

  test('the post and chat screens point at the fake account sample rows', () => {
    // fakeUuid(0, 1) in fakeAccount.ts is the first sample post.
    expect(fakeAccount).toContain('`00000000-0000-4000-8${series}00-${String(n).padStart(12');
    expect(SCREENS.post).toBe('/post/00000000-0000-4000-8000-000000000001');
    // The second is the sample article: the web shows its preview, not the publisher's page.
    expect(fakeAccount).toContain('post(FAKE_POST_IDS[1], 90, {');
    expect(SCREENS.article).toBe('/post/00000000-0000-4000-8000-000000000002');
    expect(routes.routes).toContain(SCREENS.article);
    // It has a Kouri-Vini version, so article-lou shows another one than article.
    expect(fakeAccount).toContain("story(1, 'Sample article for device tests', 'lou', 'en')");
    expect(pickScreens(['article', 'article-lou'])).toEqual(['article', 'article-lou']);
    expect(fakeAccount).toContain("'fake-chat'");
    expect(SCREENS.chat).toBe('/conversation/fake-chat');
  });

  test('the description shows before beside after, in light and dark', () => {
    const md = markdown('https://example.com/pr-1', ['home']);
    expect(shotName('home', 'dark')).toBe('home.dark.png');
    expect(md).toContain('#### light');
    expect(md).toContain('#### dark');
    expect(md).toContain('![home before, light](https://example.com/pr-1/before/home.light.png)');
    expect(md).toContain('![home after, dark](https://example.com/pr-1/after/home.dark.png)');
    expect(md.match(/!\[/g)).toHaveLength(4);
  });

  test('the address is known before the PR has a number', () => {
    const url = 'https://raw.githubusercontent.com/kv/app/pr-screenshots/claude-new-tab-x1';
    expect(evidenceUrl('https://github.com/kv/app.git\n', 'claude/new-tab-x1')).toBe(url);
    expect(evidenceUrl('git@github.com:kv/app.git', 'claude/new-tab-x1')).toBe(url);
  });
});
