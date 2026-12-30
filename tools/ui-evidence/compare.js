#!/usr/bin/env node
// Before and after screenshots, light and dark, for a PR that changes what
// members see (AGENTS.md, Design). Signs up through the fake account's gate,
// as .maestro/common/sign-up.yaml does, then opens each screen in the app
// without reloading, so the sample data shows.
//
// Usage: node tools/ui-evidence/compare.js <beforeDist> <afterDist> <outDir> [screen ...]
// Build each dist with `EXPO_PUBLIC_FAKE_ACCOUNT=1 npx -w @kv/mobile expo export -p web
// --output-dir <dir>`: once on main (before) and once on the PR's branch (after).
// Screens are names from SCREENS below; the default is all of them. A name with a language
// after a dash (`news-lou`) opens that screen with that app language.
// CHROMIUM_PATH points at a Chromium when `npx playwright install` can't download one.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { serve } = require('./serve');

const FIRST_POST = '/post/00000000-0000-4000-8000-000000000001';

// name → route. Add a screen here when a PR changes one that isn't listed.
const SCREENS = {
  home: '/home',
  post: FIRST_POST,
  article: '/post/00000000-0000-4000-8000-000000000002',
  chat: '/conversation/fake-chat',
  messages: '/messages',
  community: '/community',
  news: '/news',
  library: '/library',
  compose: '/compose',
  newEvent: '/event/new',
  notifications: '/notifications',
  settings: '/settings',
  group: '/group/fake-club',
  manageGroup: '/group/manage/fake-club',
  profile: '/actor/fake-member',
  editProfile: '/edit-profile',
  people: '/people',
  learning: '/learning',
  resource: '/resource/fake-resource-1',
  video: '/resource/fake-resource-6',
  podcast: '/resource/fake-resource-7',
  feedback: '/feedback',
};

// Screens with a text box get a line typed in, so the send button shows enabled.
const TYPE_IN = new Set(['post', 'chat', 'compose']);

const SCHEMES = ['light', 'dark'];

// The app languages a screen can be opened in, by the name its button shows.
const LANGUAGES = { en: 'English', fr: 'French', lou: 'Kouri-Vini', es: 'Spanish' };

/**
 * How the switch names a language, for a screen reader. Outside English every name goes on with
 * "No checked term yet, shown in English.", so only the start tells the four buttons apart.
 */
const languageButton = (language) => ({ name: new RegExp(`^${language}(\\.|$)`) });

/** `news-lou` is the News screen with the app in Kouri-Vini; a bare name is in English. */
function parseScreen(name) {
  const [screen, language = 'en', ...rest] = name.split('-');
  return {
    screen,
    route: SCREENS[screen],
    language: rest.length ? undefined : LANGUAGES[language],
  };
}

function pickScreens(names) {
  if (!names.length) return Object.keys(SCREENS);
  const unknown = names.filter((n) => !parseScreen(n).route || !parseScreen(n).language);
  if (unknown.length) throw new Error(`Unknown screen: ${unknown.join(', ')}`);
  return names;
}

function shotName(screen, scheme) {
  return `${screen}.${scheme}.png`;
}

// The markdown a PR description shows: one table per scheme, before beside after.
function markdown(baseUrl, screens) {
  const url = (side, s, scheme) => `${baseUrl}/${side}/${shotName(s, scheme)}`;
  return SCHEMES.map((scheme) => {
    const rows = screens.map(
      (s) =>
        `| ${s} | ![${s} before, ${scheme}](${url('before', s, scheme)}) | ` +
        `![${s} after, ${scheme}](${url('after', s, scheme)}) |`,
    );
    return [
      `#### ${scheme}`,
      '',
      '| Screen | Before | After |',
      '| --- | --- | --- |',
      ...rows,
    ].join('\n');
  }).join('\n\n');
}

/**
 * The folder on the pr-screenshots branch, named after the PR's branch: the number only exists once
 * the PR is open, and by then the gate has already failed on a description without screenshots.
 */
function evidenceFolder(branch) {
  return branch.replace(/[^\w.-]+/g, '-');
}

function evidenceUrl(remote, branch) {
  const repo = remote
    .trim()
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .slice(-2)
    .join('/');
  return `https://raw.githubusercontent.com/${repo}/pr-screenshots/${evidenceFolder(branch)}`;
}

/** Signs up through the gate: with the fake account's codes, or a local stack's. */
async function signUp(page, base, account = {}) {
  const {
    email = 'tester@example.com',
    code = async () => '000000',
    invite = 'TEST-INVITE',
    name = 'Tester',
  } = account;
  const tap = async (text) => {
    await page.getByText(text, { exact: true }).first().click();
    await page.waitForTimeout(500);
  };
  const fill = (id, value) => page.getByTestId(id).fill(value);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await tap('Continue');
  await tap('Continue with email');
  await fill('email-address', email);
  await tap('Send code');
  await fill('email-code', await code(email));
  await tap('Continue');
  await fill('age-month', '4');
  await fill('age-year', '1990');
  await tap('Continue');
  await fill('invite-code', invite);
  await tap('Continue');
  await tap('I agree');
  await fill('profile-name', name);
  await page.getByTestId('profile-save').click();
  await page.waitForTimeout(800);
  await page.getByTestId('suggestions-finish').click();
  await page.getByTestId('tab-home').waitFor();
  // The dev version's note after sign-in (Toast) would cover the first screens.
  await page.getByTestId('toast').waitFor({ state: 'detached' });
}

// Changes the app's language with the button in the header of the tab screens.
async function setLanguage(page, language) {
  await openRoute(page, SCREENS.home);
  await page.getByRole('button', { name: 'App language' }).first().click();
  await page.getByRole('radio', languageButton(language)).click();
  await page.waitForTimeout(600);
}

// A reload would drop the fake account's state, so move inside the app.
async function openRoute(page, to) {
  await page.evaluate((route) => {
    window.history.pushState({}, '', route);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, to);
  await page.waitForTimeout(600);
}

async function captureSide(browser, dist, out, screens) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error(`No web export at ${dist}.`);
  }
  fs.mkdirSync(out, { recursive: true });
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const scheme of SCHEMES) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        colorScheme: scheme,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      await signUp(page, base);
      let current = LANGUAGES.en;
      for (const name of screens) {
        const { screen, route, language } = parseScreen(name);
        if (language !== current) await setLanguage(page, language);
        current = language;
        await openRoute(page, route);
        if (TYPE_IN.has(screen)) {
          const box = page.getByRole('textbox').last();
          if (await box.count()) await box.fill('See you there.');
          await page.waitForTimeout(300);
        }
        await page.screenshot({ path: path.join(out, shotName(name, scheme)) });
      }
      await context.close();
    }
  } finally {
    server.close();
  }
}

async function main() {
  const [before, after, out, ...names] = process.argv.slice(2);
  if (!before || !after || !out) {
    console.error(
      'Usage: node tools/ui-evidence/compare.js <beforeDist> <afterDist> <outDir> [screen ...]',
    );
    process.exit(1);
  }
  const screens = pickScreens(names);
  const { chromium } = require('playwright');
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  try {
    await captureSide(browser, path.resolve(before), path.join(out, 'before'), screens);
    await captureSide(browser, path.resolve(after), path.join(out, 'after'), screens);
  } finally {
    await browser.close();
  }
  console.log(`Saved ${screens.length * SCHEMES.length * 2} screenshots to ${out}`);
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const branch = git('branch', '--show-current');
  console.log(`Push it to the pr-screenshots branch as ${evidenceFolder(branch)}/ first.`);
  console.log('Then open the PR with this under "## Verification":\n');
  console.log(markdown(evidenceUrl(git('remote', 'get-url', 'origin'), branch), screens));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = {
  SCREENS,
  LANGUAGES,
  languageButton,
  signUp,
  pickScreens,
  shotName,
  markdown,
  evidenceUrl,
};
