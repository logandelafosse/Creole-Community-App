const fs = require('node:fs');
const path = require('node:path');

const config = fs.readFileSync(path.join(__dirname, '..', '..', '.gitleaks.toml'), 'utf8');

// gitleaks uses Go regexes; these two only use syntax JS shares, apart from (?i).
function rule(id) {
  const block = config.split('[[rules]]').find((b) => b.includes(`id = "${id}"`));
  let src = /regex = '''(.+)'''/.exec(block)[1];
  let flags = '';
  if (src.startsWith('(?i)')) {
    src = src.slice(4);
    flags = 'i';
  }
  return new RegExp(src, flags);
}

// Fake keys are built at run time so the repo never holds one.
const jwt = ['eyJ' + 'h'.repeat(20), 'p'.repeat(30), 's'.repeat(30)].join('.');
const secret = 'sb_' + 'secret_' + 'x'.repeat(32);

describe('.gitleaks.toml', () => {
  test('keeps the default rules', () => {
    expect(config).toMatch(/\[extend\]\s*useDefault = true/);
  });

  test('catches a fake service role key', () => {
    expect(rule('supabase-service-role-key').test(`SUPABASE_SERVICE_ROLE_KEY=${jwt}`)).toBe(true);
    expect(rule('supabase-service-role-key').test(`serviceRoleKey: '${secret}'`)).toBe(true);
  });

  test('catches a Supabase secret key', () => {
    expect(rule('supabase-secret-key').test(secret)).toBe(true);
  });

  test('ignores a mere mention of the name', () => {
    expect(rule('supabase-service-role-key').test('never ship the service_role key')).toBe(false);
  });
});
