// Gets the web export ready for a free static host (K104, ADR 0012). The web
// app is one page (web.output "single"), so the host must answer every path,
// such as /post/<id>, with index.html; each host has its own way to say so.
//   node tools/release/prepare-web.js --host <github-pages|cloudflare-pages|netlify> [--dist apps/mobile/dist/web]
// Run it after `npm run build` (or `expo export --platform web`), in the same
// shell, with the same EXPO_PUBLIC_* values (and WEB_BASE_URL, if any). It
// refuses an export made without a backend: such a build has no gate, so a
// visitor would see the app's screens. It writes nothing when it refuses.
const fs = require('node:fs');
const path = require('node:path');

const { FAKE_ACCOUNT_CLIENT_MARKER } = require('./check-export');

const ROOT = path.resolve(__dirname, '..', '..');

/** What each host needs beside the export. */
const HOSTS = {
  // Unknown paths get 404.html, so it is the app too. .nojekyll keeps the
  // _expo folder: Jekyll drops folders that start with an underscore.
  'github-pages': (dir) => {
    fs.copyFileSync(path.join(dir, 'index.html'), path.join(dir, '404.html'));
    fs.writeFileSync(path.join(dir, '.nojekyll'), '');
    return ['404.html', '.nojekyll'];
  },
  // With no top-level 404.html, Pages serves index.html for any unknown path.
  'cloudflare-pages': () => [],
  netlify: (dir) => {
    fs.writeFileSync(path.join(dir, '_redirects'), '/*    /index.html   200\n');
    return ['_redirects'];
  },
};

function jsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return jsFiles(full);
    return e.name.endsWith('.js') ? [full] : [];
  });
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
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  if (url && !js.some((s) => s.includes(url))) {
    findings.push('this export was not exported with EXPO_PUBLIC_SUPABASE_URL set to this value');
  }
  if (js.some((s) => s.includes(FAKE_ACCOUNT_CLIENT_MARKER))) {
    findings.push('the export holds the fake account client');
  }
  const base = env.WEB_BASE_URL ?? '';
  if (!fs.readFileSync(index, 'utf8').includes(`="${base}/_expo/`)) {
    findings.push(`index.html does not load the app from WEB_BASE_URL "${base}"; export again`);
  }
  if (host === 'cloudflare-pages' && fs.existsSync(path.join(dir, '404.html'))) {
    findings.push('a top-level 404.html turns off Cloudflare Pages\u2019 fallback to index.html');
  }
  return findings;
}

/** Checks the export, then writes the host's files into it. */
function prepare(dir, host, env = process.env) {
  const findings = check(dir, host, env);
  if (findings.length) return { findings, written: [] };
  return { findings, written: HOSTS[host](dir) };
}

function main(argv = process.argv.slice(2)) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const dir = path.resolve(arg('--dist') ?? path.join(ROOT, 'apps/mobile/dist/web'));
  const { findings, written } = prepare(dir, arg('--host') ?? '');
  if (findings.length) {
    console.error(`Web export not ready:\n  ${findings.join('\n  ')}`);
    return 1;
  }
  console.log(
    `Web export ready for ${arg('--host')} in ${dir}. Added: ${written.join(', ') || 'nothing'}.`,
  );
  return 0;
}

module.exports = { prepare, HOSTS };

if (require.main === module) process.exit(main());
