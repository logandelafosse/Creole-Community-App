// The phones of the member tool: one browser for everyone, and a page each. It runs until `stop`, so
// a person's screen is still there at the next command. Started by member.mjs, never by hand.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

import { launch } from './browser.mjs';
import { callOf, cut, readable, tally, target } from './lib.mjs';

const require = createRequire(import.meta.url);
const { serve } = require('../ui-evidence/serve.js');

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const web = await serve(config.web);
const base = `http://127.0.0.1:${web.address().port}`;
const browser = await launch();
const people = new Map();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function person(who) {
  if (people.has(who)) return people.get(who);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    locale: 'en-US',
    timezoneId: 'America/Chicago',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const session = JSON.parse(readFileSync(config.sessions, 'utf8'))[who];
  if (session) {
    await context.addInitScript((items) => {
      if (localStorage.getItem('member-tool')) return;
      localStorage.setItem('member-tool', '1');
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    }, session);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const me = {
    context,
    page,
    calls: [],
    trouble: [],
    waiting: new Set(),
    slow: false,
    lose: null,
    seen: '',
  };
  page.on('dialog', async (dialog) => {
    me.trouble.push(`the browser asked: ${dialog.message()} (answered yes)`);
    await dialog.accept();
  });
  page.on('pageerror', (e) => me.trouble.push(`the app broke: ${e.message}`));
  page.on('console', (m) => {
    // The browser's own line about a refused call says less than the one below.
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
      me.trouble.push(`console: ${m.text().slice(0, 300)}`);
  });
  page.on('request', (r) => {
    const call = callOf(r.url());
    if (!call) return;
    me.calls.push(call.name);
    me.waiting.add(r);
  });
  page.on('requestfailed', (r) => {
    me.waiting.delete(r);
    const call = callOf(r.url());
    if (call) me.trouble.push(`${call.name}: no answer (${r.failure()?.errorText})`);
  });
  page.on('requestfinished', async (r) => {
    const res = await r.response().catch(() => null);
    const call = callOf(r.url());
    if (call && res && res.status() >= 400) {
      const body = await res.text().catch(() => '');
      me.trouble.push(`${call.name}: refused with ${res.status()} ${body.slice(0, 200)}`);
    }
    me.waiting.delete(r);
  });
  await page.route(
    (url) => callOf(url.href) !== null,
    async (route) => {
      const { name } = callOf(route.request().url());
      if (me.slow) await pause(4_000);
      if (me.lose !== name) return route.continue().catch(() => undefined);
      me.lose = null;
      await route.fetch().catch(() => undefined);
      me.trouble.push(`${name}: the server did it, and the answer got lost`);
      return route.abort('connectionreset').catch(() => undefined);
    },
  );
  people.set(who, me);
  return me;
}

/** The one thing on the screen that a person means. */
async function find(page, text) {
  const { testId, role, name, nth } = target(text);
  const ways = testId
    ? [page.getByTestId(testId)]
    : role
      ? [page.getByRole(role, { name, exact: true }), page.getByRole(role, { name })]
      : [
          page.getByRole('button', { name, exact: true }),
          page.getByRole('link', { name, exact: true }),
          page.getByRole('tab', { name, exact: true }),
          page.getByLabel(name, { exact: true }),
          page.getByText(name, { exact: true }),
          page.getByPlaceholder(name, { exact: true }),
          page.getByLabel(name),
          page.getByText(name),
        ];
  for (const way of ways) {
    // Screens under the one in front stay in the page, out of sight.
    const seen = way.filter({ visible: true });
    const count = await seen.count();
    if (nth !== null && nth < count) return seen.nth(nth);
    if (nth === null && count === 1) return seen;
    if (nth === null && count > 1)
      throw new Error(`${count} things match "${text}". Say which: "${text}@1" to "@${count}".`);
  }
  throw new Error(`Nothing on this screen matches "${text}".`);
}

/** Until the server has answered and the screen shows something and is still, for 10 seconds at most. */
async function settle(me) {
  let before = null;
  for (let i = 0; i < 50; i++) {
    await pause(200);
    const now = await me.page
      .locator('body')
      .ariaSnapshot()
      .catch(() => '');
    if (!me.waiting.size && now === before && now.trim() && !/progressbar/.test(now)) return;
    before = now;
  }
}

async function photo(page, width, height, hue) {
  const url = await page.evaluate(
    ([w, h, color]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const pen = canvas.getContext('2d');
      pen.fillStyle = `hsl(${color} 60% 60%)`;
      pen.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.9);
    },
    [width, height, hue],
  );
  return {
    name: `photo-${hue}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.from(url.split(',')[1], 'base64'),
  };
}

const steps = {
  open: ({ page }, route) => page.goto(base + route, { waitUntil: 'load', timeout: 20_000 }),
  go: ({ page }, route) =>
    page.evaluate((to) => {
      window.history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    }, route),
  back: ({ page }) => page.goBack({ waitUntil: 'commit' }),
  reload: ({ page }) => page.reload({ waitUntil: 'load', timeout: 20_000 }),
  look: async () => undefined,
  tap: async ({ page }, what) => (await find(page, what)).click(),
  twice: async ({ page }, what) => (await find(page, what)).dblclick({ delay: 20 }),
  hold: async ({ page }, what) => (await find(page, what)).click({ delay: 900 }),
  fill: async ({ page }, what, text) => (await find(page, what)).fill(text),
  photo: async (me, what) => {
    const button = await find(me.page, what);
    me.photos = (me.photos ?? 0) + 1;
    const file = await photo(me.page, 1600, 1200, me.photos * 60);
    const [chooser] = await Promise.all([me.page.waitForEvent('filechooser'), button.click()]);
    await chooser.setFiles(file);
  },
  scroll: async ({ page }, where = 'down') => {
    if (where !== 'down' && where !== 'up')
      return (await find(page, where)).scrollIntoViewIfNeeded();
    await page.mouse.move(195, 420);
    return page.mouse.wheel(0, where === 'down' ? 700 : -700);
  },
  wait: ({ page }, what) =>
    /^\d+$/.test(what)
      ? pause(Math.min(Number(what), 60) * 1000)
      : page.getByText(what).filter({ visible: true }).first().waitFor({ timeout: 30_000 }),
  offline: ({ context }) => context.setOffline(true),
  slow: async (me) => {
    me.slow = true;
  },
  lose: async (me, call) => {
    me.lose = call;
  },
  online: async (me) => {
    Object.assign(me, { slow: false, lose: null });
    await me.context.setOffline(false);
  },
  dark: ({ page }) => page.emulateMedia({ colorScheme: 'dark' }),
  light: ({ page }) => page.emulateMedia({ colorScheme: 'light' }),
};

async function act(who, verb, args) {
  const me = await person(who);
  const { page } = me;
  if (page.url() === 'about:blank' && verb !== 'open') await steps.open(me, '/');
  me.calls.length = 0;
  let failed = '';
  if (verb === 'shot') {
    mkdirSync(config.shots, { recursive: true });
    const file = path.join(config.shots, `${args[0].replace(/[^\w-]+/g, '-')}.png`);
    await page.screenshot({ path: file });
    return `Saved ${file}`;
  }
  try {
    await steps[verb](me, ...args);
  } catch (e) {
    failed = e.message.split('\n')[0];
  }
  await settle(me);
  const screen = readable(await page.locator('body').ariaSnapshot());
  const same = screen === me.seen && verb !== 'look';
  me.seen = screen;
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  // Kept until somebody reads it, because an error can come after the last step was printed.
  const trouble = me.trouble.splice(0);
  return [
    `${who} is at ${page.url().slice(base.length) || '/'}`,
    failed && `! COULD NOT DO IT: ${failed}`,
    ...trouble.map((line) => `! ${line}`),
    me.waiting.size > 0 && `! still waiting for the server: ${me.waiting.size}`,
    wide && '! the screen is wider than the phone',
    me.calls.length > 0 && `Server calls: ${tally(me.calls)}`,
    same ? '(the same screen as before)' : args[0] === 'all' ? screen : cut(screen),
  ]
    .filter(Boolean)
    .join('\n');
}

const server = http.createServer(async (req, res) => {
  try {
    let body = '';
    for await (const part of req) body += part;
    const { who, verb, args } = JSON.parse(body || '{}');
    if (verb === 'stop') {
      res.end('ok');
      await browser.close().catch(() => undefined);
      process.exit(0);
    }
    if (!verb) return res.end('ok');
    res.end(await act(who, verb, args));
  } catch (e) {
    res.statusCode = 500;
    res.end(e.message);
  }
});
server.listen(0, '127.0.0.1', () =>
  writeFileSync(
    config.ready,
    JSON.stringify({ port: server.address().port, base, pid: process.pid }),
  ),
);
