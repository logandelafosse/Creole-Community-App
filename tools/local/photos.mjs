#!/usr/bin/env node
// Smoke test for photos, in a browser, against a running local stack with Storage: picks
// photos the way a member does, posts them, and checks what the app shows and what was
// stored. CI job `local-stack` runs it. On your machine, with the stack up
// (`npm run local:start`):
//
//   npx -w @kv/mobile expo export -p web --output-dir /tmp/kv-web
//   LOCAL_PUBLISHABLE_KEY=<key> node tools/local/photos.mjs /tmp/kv-web [screenshot folder]
//
// CHROMIUM_PATH points at a Chromium when `npx playwright install` can't download one.
// It covers the web app only. Phones pick, turn and resize photos with their own code, and the
// browser drops a photo's metadata before the app's own removal (packages/media tests) runs.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { createClient } from '@supabase/supabase-js';

import { readCode } from './mail.mjs';
import { inspectJpeg, uploadOf, withPhoneMetadata } from './photos-lib.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { signUp } = require('../ui-evidence/compare.js');
const { serve } = require('../ui-evidence/serve.js');

const [dist, shots] = process.argv.slice(2);
if (!dist) throw new Error('Usage: node tools/local/photos.mjs <web export> [screenshot folder]');
const API = process.env.LOCAL_API_URL ?? 'http://127.0.0.1:54321';
const KEY = process.env.LOCAL_PUBLISHABLE_KEY;
if (!KEY) throw new Error('Set LOCAL_PUBLISHABLE_KEY (from `supabase status`).');

function check(cond, message) {
  if (!cond) throw new Error(message);
  console.log(`ok - ${message}`);
}

const server = await serve(path.resolve(dist));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
page.setDefaultTimeout(30_000);

/** Every file the app uploaded since the last call, as { bucket, id, file, bytes }. */
let sent = [];
page.on('request', (req) => {
  const upload = uploadOf(req.method(), req.url());
  if (upload) sent.push({ ...upload, bytes: req.postDataBuffer() });
});
function uploads() {
  const list = sent;
  sent = [];
  return list;
}

/** A picture file with a red top-left corner, `width` by `height`. */
async function picture(name, width, height, { type = 'image/jpeg', orientation } = {}) {
  const base64 = await page.evaluate(
    ([w, h, mime, sideways]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#d2c8b4';
      pen.fillRect(0, 0, w, h);
      // Stored on its side (orientation 6), the top-left corner is at the bottom left.
      pen.fillStyle = '#dc1e1e';
      pen.fillRect(0, sideways ? h * 0.75 : 0, w / 4, h / 4);
      return canvas.toDataURL(mime, 0.92).split(',')[1];
    },
    [width, height, type, orientation === 6],
  );
  const bytes = Buffer.from(base64, 'base64');
  const buffer = type === 'image/jpeg' ? withPhoneMetadata(bytes, orientation) : bytes;
  return { name, mimeType: type, buffer };
}

async function pick(button, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await chooser.setFiles(file);
}

/** Opens a screen without a reload. */
async function go(route) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, route);
}

async function shoot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/** The `count` photos of the post in view, once each has loaded, as { width, height, red }. */
async function shown(where, count) {
  const photos = where.locator('[data-testid^="feed-item-photo-"] img');
  await photos.nth(count - 1).waitFor({ state: 'attached' });
  return photos.evaluateAll((list) =>
    Promise.all(
      list.map(async (img) => {
        const file = await createImageBitmap(await (await fetch(img.src)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = file.width;
        canvas.height = file.height;
        const pen = canvas.getContext('2d');
        pen.drawImage(file, 0, 0);
        const [r, g] = pen.getImageData(file.width / 16, file.height / 16, 1, 1).data;
        return { width: file.width, height: file.height, red: r > 180 && g < 80 };
      }),
    ),
  );
}

async function write(text, files) {
  await page.getByTestId('home-write').click();
  await page.getByTestId('compose-text').fill(text);
  for (const [i, file] of files.entries()) {
    await pick(page.getByTestId('compose-add-photos'), file);
    await page.getByText(`${i + 1} of 4 photos`).waitFor();
  }
  await page.getByTestId('compose-send').click();
}

function checkStored(files, longest, label) {
  const wrong = files.filter(({ file, bytes }) => {
    const jpeg = inspectJpeg(bytes);
    return jpeg.metadata || Math.max(jpeg.width, jpeg.height) !== longest[file];
  });
  check(files.length > 0 && wrong.length === 0, label);
}

try {
  // In every post's text, so posts from an earlier run on this stack never match.
  const run = Date.now();
  const email = `local-photos-${run}@example.com`;
  await signUp(page, base, { email, code: readCode, invite: 'LOCAL-INVITE', name: 'Photo Tester' });

  // One post with four photos: wide, tall, stored on its side, and a PNG.
  const four = [
    await picture('wide.jpg', 4032, 3024),
    await picture('tall.jpg', 3024, 4032),
    await picture('sideways.jpg', 4032, 3024, { orientation: 6 }),
    await picture('drawing.png', 1600, 1200, { type: 'image/png' }),
  ];
  await write(`Four photos ${run}`, four);
  const post = page.getByTestId('feed-item').filter({ hasText: `Four photos ${run}` });
  const sizes = [
    { width: 1080, height: 810, red: true },
    { width: 810, height: 1080, red: true },
    { width: 810, height: 1080, red: true },
    { width: 1080, height: 810, red: true },
  ];
  const same = (photos) => JSON.stringify(photos) === JSON.stringify(sizes);
  check(same(await shown(post, 4)), 'a post with four photos shows them in order, upright');
  await shoot('home');
  const stored = uploads();
  check(
    stored.every((f) => f.bucket === 'posts') &&
      stored
        .map((f) => f.file)
        .sort()
        .join() === [...Array(4).fill('feed.jpg'), ...Array(4).fill('thumb.jpg')].join(),
    'each photo is stored twice, in the private bucket',
  );
  checkStored(
    stored,
    { 'thumb.jpg': 240, 'feed.jpg': 1080 },
    'at 240 and 1080 pixels, with no camera name or location left',
  );
  await post.click();
  await page.getByTestId('comment-input').waitFor();
  const opened = page
    .getByTestId('feed-item')
    .filter({ hasText: `Four photos ${run}` })
    .last();
  check(same(await shown(opened, 4)), 'the post page shows them too');
  const cut = await opened.locator('[data-testid^="feed-item-photo-"]').evaluateAll(
    (frames, natural) =>
      frames.filter((frame, i) => {
        const { width, height } = frame.getBoundingClientRect();
        return Math.abs(width / height - natural[i]) > 0.02;
      }).length,
    sizes.map((photo) => photo.width / photo.height),
  );
  check(cut === 0, 'whole, each in its own shape');
  await shoot('post');

  // The link the app got opens the photo; the plain address and a visitor don't.
  const link = await opened.locator('img').last().getAttribute('src');
  const { exp, iat } = JSON.parse(
    Buffer.from(new URL(link).searchParams.get('token').split('.')[1], 'base64url'),
  );
  check(exp - iat === 15 * 60, 'a photo link lasts 15 minutes');
  const file = new URL(link).pathname.replace('/storage/v1/object/sign/posts/', '');
  check(
    stored.some((f) => file.endsWith(`/${f.id}/feed.jpg`)),
    'the link is for the photo just posted',
  );
  const plain = await fetch(`${API}/storage/v1/object/public/posts/${file}`);
  const visitor = createClient(API, KEY, { auth: { persistSession: false } });
  const signed = await visitor.storage.from('posts').createSignedUrl(file, 60);
  check(!plain.ok && signed.error, 'without it, the photo stays closed');

  // A file that is no picture: the reason under it, and nothing posted.
  await go('/home');
  await write(`Not a picture ${run}`, [
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
  ]);
  await page.getByText("That photo couldn't be read. Try another one.").waitFor();
  check(uploads().length === 0, 'a file that is no picture is refused with the reason');
  await shoot('refused');
  await page.getByText('Discard draft', { exact: true }).click();
  await page.getByText('Cancel', { exact: true }).click();
  await post.waitFor();
  const refused = page.getByTestId('feed-item').filter({ hasText: `Not a picture ${run}` });
  check((await refused.count()) === 0, 'and its post is not in the feed');

  // The connection drops halfway, then Post is pressed again.
  let offline = true;
  await context.route('**/storage/v1/object/posts/**/feed.jpg', (route) =>
    offline ? route.abort() : route.continue(),
  );
  await write(`Sent again ${run}`, [four[0]]);
  await page.getByText('You seem to be offline. Check your connection and try again.').waitFor();
  offline = false;
  await page.getByTestId('compose-send').click();
  const again = page.getByTestId('feed-item').filter({ hasText: `Sent again ${run}` });
  check((await shown(again, 1)).length === 1, 'after a dropped connection, Post works again');
  uploads();

  // A page claim with four photos as proof, which moderators read closely.
  await go('/directory');
  await page.getByText('Chinbo', { exact: true }).last().click();
  await page.getByText('Claim this page', { exact: true }).last().click();
  await page.getByTestId('claim-proof').fill('I run this page.');
  for (const [i, photo] of four.entries()) {
    await pick(page.getByTestId('claim-add-photo'), photo);
    await page.getByText(`${i + 1} of 4 photos`).waitFor();
  }
  await page.getByTestId('claim-send').click();
  await page.getByTestId('claim-send').waitFor({ state: 'detached' });
  const proof = uploads();
  check(
    proof.length === 4 && proof.every((f) => f.bucket === 'claims'),
    'a new member claims a page with four photos',
  );
  // The PNG is smaller than 2048 and is never enlarged.
  checkStored(
    proof.slice(0, 3),
    { 'full.jpg': 2048 },
    'stored once each at 2048 pixels, with no camera name or location left',
  );
  await shoot('claim');
} catch (e) {
  await shoot('failed');
  throw e;
} finally {
  await browser.close();
  server.close();
}
