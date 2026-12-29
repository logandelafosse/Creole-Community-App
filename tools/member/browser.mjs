import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');

/** Playwright's own Chromium, or the one at CHROMIUM_PATH where that can't be downloaded. */
export function launch() {
  const executablePath = process.env.CHROMIUM_PATH;
  return chromium.launch(
    executablePath
      ? { executablePath, args: ['--no-sandbox', '--headless=shell', '--disable-gpu'] }
      : {},
  );
}
