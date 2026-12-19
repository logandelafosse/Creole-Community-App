const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan, checkBudget, FAKE_ACCOUNT_CLIENT_MARKER } = require('../release/check-export');

// Secret-looking strings are built at run time so the repo never holds one.
const fakeSk = 's' + 'k-' + 'a'.repeat(24);
const fakeSbSecret = 'sb_' + 'secret_' + 'a1'.repeat(12);
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = (claims) =>
  `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.${'s'.repeat(43)}`;
const fakePem = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIE\n-----END ' + 'PRIVATE KEY-----';

function makeDist(contents) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-dist-'));
  for (const platform of ['android', 'ios', 'web']) {
    const dir = path.join(dist, platform, '_expo/static/js', platform);
    fs.mkdirSync(dir, { recursive: true });
    const ext = platform === 'web' ? 'js' : 'hbc';
    fs.writeFileSync(path.join(dir, `entry.${ext}`), contents[platform] ?? 'console.log(1)');
  }
  return dist;
}

describe('export scan', () => {
  test('a clean export passes and reports sizes', () => {
    const { findings, sizes } = scan(makeDist({ web: 'var task-list = 1; disk-usage' }));
    expect(findings).toEqual([]);
    expect(sizes.android).toBeGreaterThan(0);
  });

  test.each([
    ['service_role', 'role:"service' + '_role"'],
    ['sk- secret key', `key="${fakeSk}"`],
    ['Supabase secret key', `key="${fakeSbSecret}"`],
    ['fake account client', FAKE_ACCOUNT_CLIENT_MARKER],
    ['server variable SUPABASE_SERVICE_ROLE_KEY', 'process.env.SUPABASE_SERVICE_' + 'ROLE_KEY'],
    ['private key', `k="${fakePem}"`],
    ['secret-role JWT', `key="${fakeJwt({ iss: 'supabase', role: 'service' + '_role' })}"`],
    ['secret-role JWT', `key="${fakeJwt({ role: 'supabase_admin' })}"`],
  ])('fails on %s', (rule, text) => {
    const { findings } = scan(makeDist({ ios: text }));
    expect(findings.join('\n')).toContain(`ios: ${rule}`);
  });

  test('the bare sb_secret_ prefix in a library is not a key', () => {
    const prefix = 'sb_' + 'secret_';
    const lib = `key.startsWith("${prefix}")\u0000${prefix}_internal_expo_router_no_animation`;
    const { findings } = scan(makeDist({ android: lib, web: lib }));
    expect(findings).toEqual([]);
  });

  test('an anon JWT (the legacy public key) is allowed', () => {
    const { findings } = scan(
      makeDist({ web: `key="${fakeJwt({ iss: 'supabase', role: 'anon' })}"` }),
    );
    expect(findings).toEqual([]);
  });

  test('EXPO_PUBLIC_ names are allowed', () => {
    const { findings } = scan(makeDist({ web: 'process.env.EXPO_PUBLIC_SUPABASE_URL' }));
    expect(findings).toEqual([]);
  });

  test('a missing platform export is a finding', () => {
    const dist = makeDist({});
    fs.rmSync(path.join(dist, 'web'), { recursive: true });
    expect(scan(dist).findings.join('\n')).toMatch(/web: no export found/);
  });
});

describe('bundle budget', () => {
  const budget = { maxGrowthPercent: 10, baseline: { android: 1000, ios: 1000, web: 1000 } };

  test('growth up to the threshold passes, beyond fails and prints sizes', () => {
    expect(checkBudget({ android: 1100, ios: 1000, web: 900 }, budget).over).toEqual([]);
    const { over, rows } = checkBudget({ android: 1101, ios: 1000, web: 1000 }, budget);
    expect(over).toEqual(['android']);
    expect(rows.join('\n')).toMatch(/android\s+1101 bytes/);
  });
});
