// Scans the exported bundles (apps/mobile/dist/<platform>) for things that
// must never ship, and checks their size against tools/release/bundle-budget.json.
//   node tools/release/check-export.js [--dist apps/mobile/dist] [--update-baseline]
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const PLATFORMS = ['android', 'ios', 'web'];
const BUDGET_FILE = path.join(__dirname, 'bundle-budget.json');

// The fake account client (identity test double) carries this string. It must
// never reach a release bundle. Keep in sync with the fake client.
const FAKE_ACCOUNT_CLIENT_MARKER = '__kv_fake_account_client__';

// Server-only variable names that must never be in an app bundle. Names from
// .env.example that do not start with EXPO_PUBLIC_ are added at run time.
const SERVER_ENV_NAMES = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_DB_URL',
  'SUPABASE_ACCESS_TOKEN',
  'SENTRY_AUTH_TOKEN',
  'EXPO_TOKEN',
];

function serverEnvNames(root = ROOT) {
  const names = new Set(SERVER_ENV_NAMES);
  const example = path.join(root, '.env.example');
  if (fs.existsSync(example)) {
    for (const line of fs.readFileSync(example, 'utf8').split('\n')) {
      const m = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
      if (m && !m[1].startsWith('EXPO_PUBLIC_')) names.add(m[1]);
    }
  }
  return [...names];
}

// JWT roles that must never ship; `anon` (the legacy public key) may.
const SECRET_ROLES = new Set(['service_role', 'supabase_admin', 'postgres']);

// The `role` claim of every JWT-shaped string in `s`. Each part is capped so a
// long run of base64-like text in a bundle stays cheap to scan.
function jwtRoles(s) {
  const roles = [];
  for (const m of s.matchAll(
    /eyJ[A-Za-z0-9_-]{8,4096}\.(eyJ[A-Za-z0-9_-]{8,4096})\.[A-Za-z0-9_-]{16,4096}/g,
  )) {
    try {
      const role = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')).role;
      if (typeof role === 'string') roles.push(role);
    } catch {
      // Not a JWT after all.
    }
  }
  return roles;
}

function rules(root = ROOT) {
  return [
    { name: 'service_role', test: (s) => s.includes('service_role') },
    { name: 'sk- secret key', test: (s) => /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/.test(s) },
    // Real keys are sb_secret_ plus a random tail. Libraries (supabase-js) hold the bare
    // prefix, and Hermes packs its string table without gaps, so the prefix can sit next to
    // an unrelated identifier. Only a tail that starts with a letter or digit and holds a
    // digit counts.
    {
      name: 'Supabase secret key',
      test: (s) =>
        [...s.matchAll(/sb_secret_([A-Za-z0-9-][A-Za-z0-9_-]{15,})/g)].some((m) => /\d/.test(m[1])),
    },
    { name: 'private key', test: (s) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s) },
    // A legacy Supabase key is a JWT: `service_role` is only in its base64 payload.
    { name: 'secret-role JWT', test: (s) => jwtRoles(s).some((r) => SECRET_ROLES.has(r)) },
    { name: 'fake account client', test: (s) => s.includes(FAKE_ACCOUNT_CLIENT_MARKER) },
    ...serverEnvNames(root).map((name) => ({
      name: `server variable ${name}`,
      test: (s) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(s),
    })),
  ];
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const isBundle = (file) => /\.(js|hbc|bundle|map)$/.test(file) && !file.endsWith('.map');

function scan(dist, root = ROOT) {
  const findings = [];
  const sizes = {};
  const checks = rules(root);
  for (const platform of PLATFORMS) {
    const files = walk(path.join(dist, platform));
    if (files.length === 0) {
      findings.push(`${platform}: no export found in ${path.join(dist, platform)}`);
      continue;
    }
    sizes[platform] = 0;
    for (const file of files) {
      if (!isBundle(file) && !file.endsWith('.html')) continue;
      const text = fs.readFileSync(file).toString('latin1');
      if (isBundle(file)) sizes[platform] += Buffer.byteLength(text, 'latin1');
      for (const rule of checks) {
        if (rule.test(text))
          findings.push(`${platform}: ${rule.name} in ${path.relative(dist, file)}`);
      }
    }
  }
  return { findings, sizes };
}

function checkBudget(sizes, budget) {
  const over = [];
  const rows = [];
  for (const platform of PLATFORMS) {
    if (sizes[platform] === undefined) continue;
    const base = budget.baseline[platform];
    const max = Math.floor(base * (1 + budget.maxGrowthPercent / 100));
    const growth = ((sizes[platform] / base - 1) * 100).toFixed(1);
    rows.push(
      `${platform.padEnd(8)} ${String(sizes[platform]).padStart(10)} bytes  baseline ${base}  max ${max}  (${growth}%)`,
    );
    if (sizes[platform] > max) over.push(platform);
  }
  return { over, rows };
}

function main(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--dist');
  const dist = path.resolve(i === -1 ? path.join(ROOT, 'apps/mobile/dist') : argv[i + 1]);
  const { findings, sizes } = scan(dist);
  const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));

  if (argv.includes('--update-baseline')) {
    budget.baseline = { ...budget.baseline, ...sizes };
    fs.writeFileSync(BUDGET_FILE, JSON.stringify(budget, null, 2) + '\n');
    console.log('Updated bundle baseline:', sizes);
  }

  const { over, rows } = checkBudget(sizes, budget);
  console.log('Bundle sizes (JS):');
  for (const row of rows) console.log('  ' + row);

  let failed = false;
  if (findings.length) {
    failed = true;
    console.error('\nForbidden content in the export:');
    for (const f of findings) console.error('  ' + f);
  }
  if (over.length) {
    failed = true;
    console.error(
      `\nBundle grew more than ${budget.maxGrowthPercent}% over the baseline on: ${over.join(', ')}.` +
        '\nIf the growth is expected, run `npm run build -- --update-baseline` and say why in the PR.',
    );
  }
  return failed ? 1 : 0;
}

module.exports = { scan, checkBudget, serverEnvNames, FAKE_ACCOUNT_CLIENT_MARKER, PLATFORMS };

if (require.main === module) process.exit(main());
