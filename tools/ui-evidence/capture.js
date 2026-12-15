#!/usr/bin/env node
// Captures screenshots of the web export for PR UI evidence.
// Usage: node tools/ui-evidence/capture.js [distDir] [outDir]
// CI runs this after `npm run build` and uploads outDir as the
// `ui-screenshots` artifact, and prints each screen's text as an annotation. Needs a Playwright Chromium
// (`npx playwright install chromium`).
const fs = require('node:fs');
const path = require('node:path');
const { serve } = require('./serve');

const root = path.resolve(__dirname, '..', '..');
const dist = path.resolve(process.argv[2] || path.join(root, 'apps/mobile/dist/web'));
const out = path.resolve(process.argv[3] || path.join(root, 'ui-screenshots'));
const config = require('./routes.json');

// One line per screen that agents can read through the GitHub API (check-run
// annotations), since they may not be able to download the image artifact.
function describe(route, scheme, text, overflow) {
  const flat = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  const line = `${route} (${scheme})${overflow ? ' [overflows horizontally]' : ''}: ${flat}`;
  return process.env.GITHUB_ACTIONS ? `::notice title=UI ${route} ${scheme}::${line}` : line;
}

function fileName(route, scheme) {
  const slug = route.replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-') || 'index';
  return `${slug}.${scheme}.png`;
}

async function main() {
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error(`No web export at ${dist}. Run npm run build first.`);
    process.exit(1);
  }
  const { chromium } = require('playwright');
  fs.mkdirSync(out, { recursive: true });
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const failures = [];
  try {
    for (const scheme of config.colorSchemes) {
      const context = await browser.newContext({
        viewport: config.viewport,
        colorScheme: scheme,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      for (const route of config.routes) {
        errors.length = 0;
        await page.goto(base + route, { waitUntil: 'networkidle' });
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(out, fileName(route, scheme)) });
        const text = await page.evaluate(() => document.body.innerText);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        console.log(describe(route, scheme, text, overflow));
        if (!text.trim()) errors.push('page shows no text');
        if (overflow) errors.push('page is wider than the screen');
        if (errors.length) failures.push(`${route} (${scheme}): ${errors.join('; ')}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`Saved ${config.routes.length * config.colorSchemes.length} screenshots to ${out}`);
  if (failures.length) {
    console.error(`Page errors:\n${failures.join('\n')}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { fileName, describe };
