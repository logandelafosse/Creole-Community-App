#!/usr/bin/env node
// Records a walkthrough of the fake-account web export, like a person using the
// app, for a one-off preview video. Not part of the required checks.
//
//   node tools/preview-video/record.js <distDir> <outDir> [--scheme light|dark]
//   node tools/preview-video/record.js --summary <notes.txt>
//
// <distDir> is a web export built with EXPO_PUBLIC_FAKE_ACCOUNT=1. It writes
// <outDir>/raw-<scheme>.webm, <outDir>/screens[/dark]/NN-name.png and
// <outDir>/notes-<scheme>.txt (one line per screen: reached or missed).
// Every step is tolerant: a step that can't find what it needs logs a GitHub
// ::warning:: and the walk goes on. Needs a Playwright Chromium
// (`npx playwright install --with-deps --only-shell chromium`).
const fs = require('node:fs');
const path = require('node:path');
const { serve } = require('../ui-evidence/serve');

const VIEWPORT = { width: 390, height: 844 };
const PAUSE_MS = 1500; // How long each screen stays still in the video.
const STEP_TIMEOUT_MS = 6000; // How long a step looks for what it needs.
const TYPE_DELAY_MS = 45;
const inCI = !!process.env.GITHUB_ACTIONS;

// Workflow commands need %, CR and LF escaped.
function escapeData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
function escapeProperty(s) {
  return escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}
function annotate(kind, title, message) {
  if (inCI) console.log(`::${kind} title=${escapeProperty(title)}::${escapeData(message)}`);
  else console.log(`[${kind}] ${title}: ${message}`);
}

/** The first visible match among the candidates, waiting up to `timeout`. */
async function find(page, candidates, timeout = STEP_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const make of candidates) {
      const loc = make().filter({ visible: true }).first();
      if ((await loc.count().catch(() => 0)) > 0) return loc;
    }
    if (Date.now() > deadline) throw new Error('nothing visible matched');
    await page.waitForTimeout(200);
  }
}

// Candidate lists for the usual ways a label shows up on React Native Web.
const byButton = (page, name) => [
  () => page.getByRole('button', { name, exact: true }),
  () => page.getByRole('tab', { name, exact: true }),
  () => page.getByRole('link', { name, exact: true }),
  () => page.getByText(name, { exact: true }),
];
const byTestId = (page, id) => [() => page.getByTestId(id)];
const byText = (page, text) => [() => page.getByText(text, { exact: false })];

async function tap(page, candidates) {
  const loc = await find(page, candidates);
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.hover().catch(() => {});
  await page.waitForTimeout(250);
  await loc.click();
  await page.waitForTimeout(400);
}

async function type(page, candidates, text) {
  const loc = await find(page, candidates);
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.click();
  await loc.pressSequentially(text, { delay: TYPE_DELAY_MS });
  await page.waitForTimeout(300);
}

async function scroll(page, dy) {
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  const steps = 8;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, dy / steps);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(400);
}

/** Moves within the app without a reload, so the in-memory fake session stays. */
async function clientNavigate(page, route) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, route);
  await page.waitForTimeout(800);
}

async function historyBack(page) {
  await page.evaluate(() => window.history.back());
  await page.waitForTimeout(900);
}

function makeWalker(page, { base, screensDir, scheme }) {
  const notes = [];
  let n = 0;

  /** Runs one step; on failure logs a warning and goes on. Returns true if it worked. */
  async function step(name, fn) {
    try {
      await fn();
      return true;
    } catch (e) {
      const why = String(e && e.message ? e.message : e).split('\n')[0];
      annotate('warning', `Preview step skipped (${scheme})`, `${name}: ${why}`);
      return false;
    }
  }

  /**
   * One screen: waits for `expect` (a candidate list) if given, pauses so the
   * video is watchable, takes a screenshot and logs the visible text.
   */
  async function screen(slug, title, expect, expectPath) {
    n += 1;
    const file = `${String(n).padStart(2, '0')}-${slug}.png`;
    let reached = true;
    if (expect) {
      reached = await step(`${title}: wait for the screen`, () => find(page, expect));
    }
    await page.waitForTimeout(PAUSE_MS);
    await page
      .screenshot({ path: path.join(screensDir, file), fullPage: true })
      .catch((e) => annotate('warning', `Screenshot failed (${scheme})`, `${file}: ${e.message}`));
    const text = await page
      .evaluate(() => document.body.innerText)
      .then((s) => s.replace(/\s+/g, ' ').trim())
      .catch(() => '');
    const url = page.url().replace(base, '') || '/';
    if (!text) reached = false;
    if (expectPath && new URL(page.url()).pathname !== expectPath) {
      reached = false;
      annotate(
        'warning',
        `Preview screen missed (${scheme})`,
        `${title}: at ${url}, not ${expectPath}`,
      );
    }
    const status = reached ? 'reached' : 'missed';
    notes.push([file, title, status, url, text.slice(0, 200)].join(' | '));
    if (scheme === 'light' || !reached) {
      annotate('notice', `Screen ${file} (${scheme}, ${status})`, `${url}: ${text.slice(0, 200)}`);
    }
    return reached;
  }

  return { step, screen, notes };
}

async function walk(page, base, w) {
  const { step, screen } = w;

  // Gate: language, email code, age, invite, rules, profile (as .maestro/gate.yaml).
  await step('Open the app', () => page.goto(base + '/', { waitUntil: 'networkidle' }));
  await screen('language', 'Choose a language', byButton(page, 'Continue'));
  await step('Choose English', () =>
    tap(page, [
      () => page.getByRole('radio', { name: 'English', exact: true }),
      () => page.getByRole('radio', { name: /^English/ }),
      () => page.getByText('English', { exact: true }),
    ]),
  );
  await step('Continue from language', () => tap(page, byButton(page, 'Continue')));

  await screen('sign-in', 'Sign in', byButton(page, 'Continue with email'));
  await step('Continue with email', () => tap(page, byButton(page, 'Continue with email')));
  await step('Type the email address', () =>
    type(page, byTestId(page, 'email-address'), 'tester@example.com'),
  );
  await step('Send code', () => tap(page, byButton(page, 'Send code')));
  await step('Type the code 000000', () => type(page, byTestId(page, 'email-code'), '000000'));
  await screen('email-code', 'Email code', byTestId(page, 'email-code'));
  await step('Continue with the code', () => tap(page, byButton(page, 'Continue')));

  await screen('age', 'Age check', byText(page, 'When were you born?'));
  await step('Type the birth month', () => type(page, byTestId(page, 'age-month'), '4'));
  await step('Type the birth year', () => type(page, byTestId(page, 'age-year'), '1990'));
  await page.waitForTimeout(600);
  await step('Continue from age', () => tap(page, byButton(page, 'Continue')));

  await screen('invite', 'Invite code', byTestId(page, 'invite-code'));
  await step('Type the invite code', () =>
    type(page, byTestId(page, 'invite-code'), 'TEST-INVITE'),
  );
  await page.waitForTimeout(600);
  await step('Continue from invite', () => tap(page, byButton(page, 'Continue')));

  await screen('rules', 'Community rules', byButton(page, 'I agree'));
  await step('Agree to the rules', () => tap(page, byButton(page, 'I agree')));

  await screen('profile-setup', 'Set up your profile', byTestId(page, 'profile-name'));
  await step('Type a name', () => type(page, byTestId(page, 'profile-name'), 'Tester'));
  await page.waitForTimeout(600);
  await step('Save the profile', () => tap(page, byTestId(page, 'profile-save')));

  // Home feed: scroll, like a post, Following, back to Everyone.
  await screen('home', 'Home feed', byText(page, 'Sample post for device tests'), '/home');
  await step('Scroll the feed', async () => {
    await scroll(page, 500);
    await scroll(page, -500);
  });
  await step('Like a post', () =>
    // The first sample post is Sample Member's (apps/mobile/src/fakeAccount.ts).
    tap(page, byTestId(page, 'feed-item-like')),
  );
  await screen('home-liked', 'Home feed, a post liked', byTestId(page, 'feed-item-like'));
  if (await step('Open Following', () => tap(page, byButton(page, 'Following')))) {
    await screen('home-following', 'Home, Following', byText(page, 'Go to Community'));
    await step('Back to Everyone', () => tap(page, byButton(page, 'Everyone')));
  }

  // A post: comments, like a comment, add a comment, back.
  const opened = await step('Open a post', () =>
    tap(page, [
      () => page.getByTestId('feed-item').filter({ hasText: 'dance at the hall' }),
      () => page.getByTestId('feed-item'),
    ]),
  );
  if (opened) {
    await screen('post', 'Post with comments', byTestId(page, 'comment-item'));
    await step('Like a comment', () => tap(page, byTestId(page, 'comment-item-like')));
    await step('Type a comment', () =>
      type(page, byTestId(page, 'comment-input'), 'Thanks, see you there.'),
    );
    await step('Send the comment', () => tap(page, byTestId(page, 'comment-send')));
    await screen('post-commented', 'Post, comment added', byText(page, 'Thanks, see you there.'));
    await step('Back to Home', () =>
      tap(page, [() => page.getByTestId('post-back'), ...byButton(page, 'Back')]),
    );
  }

  // Compose and send a post.
  await step('Make sure Home shows', () =>
    find(page, [() => page.getByRole('button', { name: 'Write a post', exact: true })]),
  );
  if (await step('Open the composer', () => tap(page, byButton(page, 'Write a post')))) {
    await screen('compose', 'New post', byTestId(page, 'compose-text'));
    await step('Type a post', () =>
      type(page, byTestId(page, 'compose-text'), 'Hello from the preview walkthrough.'),
    );
    await step('Choose the post language', () => tap(page, byTestId(page, 'compose-language-en')));
    await screen('compose-written', 'New post, written', byTestId(page, 'compose-send'));
    await step('Send the post', () => tap(page, byTestId(page, 'compose-send')));
    await screen('home-posted', 'Home, post sent', byText(page, 'Your post is up.'));
  }

  // An author's profile and its posts section.
  const profile = await step("Open an author's profile", () =>
    tap(page, [
      () => page.getByTestId('feed-item-author').filter({ hasText: 'Sample Member' }),
      () => page.getByTestId('feed-item-author'),
    ]),
  );
  if (profile) {
    await screen('member-profile', 'Member profile', byTestId(page, 'actor-header'));
    await step('Scroll to the posts section', () => scroll(page, 600));
    await screen('member-profile-posts', 'Member profile, posts', byText(page, 'Posts'));
    if (await step('Open followers', () => tap(page, byTestId(page, 'follow-counts-followers')))) {
      await screen('followers', 'Followers', byText(page, 'Followers'));
      await step('Back to the profile', () => historyBack(page));
    }
    await step('Back to Home', () => historyBack(page));
  }

  // The other tabs.
  for (const [slug, name] of [
    ['news', 'News'],
    ['community', 'Community'],
    ['library', 'Library'],
    ['messages', 'Messages'],
  ]) {
    if (await step(`Open the ${name} tab`, () => tap(page, byButton(page, name)))) {
      await screen(slug, `${name} tab`, byText(page, name), `/${slug}`);
    }
  }

  // Events opens from Community.
  if (await step('Open the Community tab again', () => tap(page, byButton(page, 'Community')))) {
    if (await step('Open Events', () => tap(page, byButton(page, 'Events')))) {
      await screen('events', 'Events', byText(page, 'Events'), '/events');
      await step('Back from Events', () => historyBack(page));
    }
  }

  // Settings from the header, then Edit profile.
  if (await step('Open Settings', () => tap(page, byButton(page, 'Settings')))) {
    await screen('settings', 'Settings', byText(page, 'Settings'), '/settings');
    if (await step('Open Edit profile', () => tap(page, byButton(page, 'Edit profile')))) {
      await screen('edit-profile', 'Edit profile', byTestId(page, 'profile-name'), '/edit-profile');
      await step('Back to Settings', () => historyBack(page));
    }
    await step('Back from Settings', () => historyBack(page));
  }

  // Screens with no link yet: moved to in the app, so the fake session stays.
  for (const [route, slug, title, text] of [
    ['/notifications', 'notifications', 'Notifications', 'Notifications'],
    ['/moderation/queue', 'moderation-queue', 'Moderation queue', 'Moderation queue'],
    ['/moderation/claims', 'moderation-claims', 'Moderation claims', 'Claims'],
    ['/admin', 'admin', 'Admin', null],
  ]) {
    if (await step(`Go to ${route}`, () => clientNavigate(page, route))) {
      await screen(slug, title, text ? byText(page, text) : null, route);
    }
  }
}

async function record(dist, out, scheme) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error(`No web export at ${dist}. Build it with EXPO_PUBLIC_FAKE_ACCOUNT=1 first.`);
    process.exit(1);
  }
  const { chromium } = require('playwright');
  const screensDir = path.join(out, scheme === 'light' ? 'screens' : path.join('screens', scheme));
  const videoDir = path.join(out, `video-${scheme}`);
  fs.mkdirSync(screensDir, { recursive: true });
  fs.mkdirSync(videoDir, { recursive: true });

  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  let w;
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      colorScheme: scheme,
      deviceScaleFactor: 2,
      recordVideo: {
        dir: videoDir,
        size: { width: VIEWPORT.width * 2, height: VIEWPORT.height * 2 },
      },
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log(`page error: ${e.message}`));
    w = makeWalker(page, { base, screensDir, scheme });
    try {
      await walk(page, base, w);
    } catch (e) {
      annotate('warning', `Preview walk stopped (${scheme})`, String(e && e.message));
    }
    await page.waitForTimeout(PAUSE_MS);
    const video = page.video();
    await context.close();
    if (video) fs.renameSync(await video.path(), path.join(out, `raw-${scheme}.webm`));
  } finally {
    await browser.close();
    server.close();
  }
  const notes = w ? w.notes : [];
  fs.writeFileSync(path.join(out, `notes-${scheme}.txt`), notes.map((l) => l + '\n').join(''));
  const reached = notes.filter((l) => l.includes(' | reached | ')).length;
  console.log(`${scheme}: ${reached} of ${notes.length} screens reached; output in ${out}`);
  if (!reached) process.exit(1);
}

/** Prints notes.txt as a few notices, since GitHub keeps only 10 per step. */
function summary(file) {
  const lines = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    : [];
  const short = lines.map((l) => l.split(' | ').slice(0, 4).join(' | '));
  for (let i = 0; i < short.length; i += 20) {
    annotate(
      'notice',
      `Preview screens ${i + 1}-${Math.min(i + 20, short.length)}`,
      short.slice(i, i + 20).join('\n'),
    );
  }
  if (!lines.length) annotate('warning', 'Preview screens', `No screens listed in ${file}`);
}

function main(argv) {
  if (argv[0] === '--summary') return summary(argv[1]);
  const at = argv.indexOf('--scheme');
  const scheme = at >= 0 ? argv[at + 1] : 'light';
  const rest = at >= 0 ? argv.filter((_, i) => i !== at && i !== at + 1) : argv;
  if (!['light', 'dark'].includes(scheme) || rest.length < 2) {
    console.error(
      'Usage: record.js <distDir> <outDir> [--scheme light|dark] | --summary <notes.txt>',
    );
    process.exit(2);
  }
  return record(path.resolve(rest[0]), path.resolve(rest[1]), scheme);
}

if (require.main === module) {
  Promise.resolve(main(process.argv.slice(2))).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { escapeData, escapeProperty, find };
