// Gets the web export ready for a free static host (K104, ADR 0012). The web
// app is one page (web.output "single"), so the host must answer every path,
// such as /post/<id>, with index.html; each host has its own way to say so.
//   node tools/release/prepare-web.js --host <github-pages|cloudflare-pages|netlify> [--dist apps/mobile/dist/web]
// Run it after `npm run build` (or `expo export --platform web`), in the same
// shell, with the same EXPO_PUBLIC_* values (and WEB_BASE_URL, if any). It
// refuses an export made without a backend: such a build has no gate, so a
// visitor would see the app's screens. It writes nothing when it refuses.
// WEB_BASE_URL is for GitHub Pages project sites only; Cloudflare Pages and
// Netlify serve at the root, so it refuses one there.
const fs = require('node:fs');
const path = require('node:path');

const { FAKE_ACCOUNT_CLIENT_MARKER } = require('./check-export');

const ROOT = path.resolve(__dirname, '..', '..');

/**
 * Writes a file the host reads. Whatever is at that path is removed first, so
 * a link left there is replaced, not followed to a file outside the export.
 */
function writeFresh(file, data) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, data, { flag: 'wx' });
}

/** What each host needs beside the export. */
const HOSTS = {
  // Unknown paths get 404.html, so it is the app too. .nojekyll keeps the
  // _expo folder: Jekyll drops folders that start with an underscore.
  'github-pages': (dir) => {
    writeFresh(path.join(dir, '404.html'), fs.readFileSync(path.join(dir, 'index.html')));
    writeFresh(path.join(dir, '.nojekyll'), '');
    return ['404.html', '.nojekyll'];
  },
  // With no top-level 404.html, Pages serves index.html for any unknown path.
  'cloudflare-pages': () => [],
  netlify: (dir) => {
    writeFresh(path.join(dir, '_redirects'), '/*    /index.html   200\n');
    return ['_redirects'];
  },
};

/** Hosts that serve a site at the root of its own domain, never below a path. */
const ROOT_ONLY = ['cloudflare-pages', 'netlify'];

function jsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return jsFiles(full);
    return e.name.endsWith('.js') ? [full] : [];
  });
}

/** The version an export is, from the app config inside it (extra.variant); null when it doesn't say. */
function exportedVariant(js) {
  for (const s of js) {
    const found = /\\?"variant\\?":\\?"(development|production)\\?"/.exec(s);
    if (found) return found[1];
  }
  return null;
}

/** Why this export may not go to this host; empty when it may. */
function check(dir, host, env) {
  const findings = [];
  if (!Object.hasOwn(HOSTS, host)) {
    findings.push(`unknown host "${host}"; use one of: ${Object.keys(HOSTS).join(', ')}`);
  }
  for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY']) {
    if (!env[name]) findings.push(`${name} is not set; a build without it has no sign-in gate`);
  }
  if (env.EXPO_PUBLIC_FAKE_ACCOUNT === '1') {
    findings.push('EXPO_PUBLIC_FAKE_ACCOUNT=1 is for device tests only');
  }
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) {
    findings.push(`no index.html in ${dir}; run npm run build first`);
    return findings;
  }
  const js = jsFiles(dir).map((f) => fs.readFileSync(f, 'utf8'));
  for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY']) {
    const value = env[name];
    if (value && !js.some((s) => s.includes(value))) {
      findings.push(`this export was not exported with ${name} set to this value`);
    }
  }
  // The same default as app.config.ts. The dev version marks itself on every
  // screen, so the site for members must not be one.
  const variant = exportedVariant(js);
  const wanted = env.APP_VARIANT ?? 'development';
  if (variant !== wanted) {
    findings.push(
      `this export is the ${variant ?? 'unknown'} version, and APP_VARIANT asks for ${wanted}; export again`,
    );
  }
  if (js.some((s) => s.includes(FAKE_ACCOUNT_CLIENT_MARKER))) {
    findings.push('the export holds the fake account client');
  }
  // Trimmed as app.config.ts trims it.
  const base = (env.WEB_BASE_URL ?? '').trim();
  if (base && ROOT_ONLY.includes(host)) {
    findings.push(`${host} serves the app at the root of its domain; unset WEB_BASE_URL`);
  }
  if (!fs.readFileSync(index, 'utf8').includes(`="${base}/_expo/`)) {
    findings.push(`index.html does not load the app from WEB_BASE_URL "${base}"; export again`);
  }
  if (
    host === 'cloudflare-pages' &&
    fs.lstatSync(path.join(dir, '404.html'), { throwIfNoEntry: false })
  ) {
    findings.push('a top-level 404.html turns off Cloudflare Pages\u2019 fallback to index.html');
  }
  return findings;
}

/** What to tell the owner without refusing the export. */
function warnings(host, env) {
  const found = [];
  // check() made sure the export is the version APP_VARIANT names.
  if (env.APP_VARIANT !== 'production') {
    found.push(
      'this is the dev version, marked "Dev version" on every screen; the site for members ' +
        'needs APP_VARIANT=production and a new export',
    );
  }
  if (host === 'github-pages' && !(env.WEB_BASE_URL ?? '').trim()) {
    found.push(
      'no WEB_BASE_URL: right for a custom domain or a <user>.github.io site; a project ' +
        'site (<user>.github.io/<repo>) needs WEB_BASE_URL=/<repo> and a new export',
    );
  }
  return found;
}

/** Checks the export, then writes the host's files into it. */
function prepare(dir, host, env = process.env) {
  const findings = check(dir, host, env);
  if (findings.length) return { findings, warnings: [], written: [] };
  return { findings, warnings: warnings(host, env), written: HOSTS[host](dir) };
}

function main(argv = process.argv.slice(2), env = process.env) {
  const bad = [];
  const arg = (name) => {
    const i = argv.indexOf(name);
    if (i === -1) return undefined;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) bad.push(`${name} needs a value`);
    return value;
  };
  const distArg = arg('--dist');
  const host = arg('--host') ?? '';
  if (bad.length) {
    console.error(`Web export not ready:\n  ${bad.join('\n  ')}`);
    return 1;
  }
  const dir = path.resolve(distArg ?? path.join(ROOT, 'apps/mobile/dist/web'));
  const res = prepare(dir, host, env);
  if (res.findings.length) {
    console.error(`Web export not ready:\n  ${res.findings.join('\n  ')}`);
    return 1;
  }
  for (const w of res.warnings) console.warn(`Warning: ${w}`);
  console.log(
    `Web export ready for ${host} in ${dir}. Added: ${res.written.join(', ') || 'nothing'}.`,
  );
  return 0;
}

module.exports = { prepare, main, HOSTS };

if (require.main === module) process.exit(main());
