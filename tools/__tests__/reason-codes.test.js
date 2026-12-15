// Every admission reason code (moderation.reason_codes) has a plain English
// message at errors.<code>, so a refused write never shows a raw code.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

function reasonCodes() {
  const dir = path.join(root, 'supabase', 'migrations');
  const codes = new Set();
  for (const file of fs.readdirSync(dir).sort()) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const re = /insert into moderation\.reason_codes \(code\) values([\s\S]*?);/g;
    for (const m of sql.matchAll(re)) {
      for (const c of m[1].matchAll(/\('([a-z_]+)'\)/g)) codes.add(c[1]);
    }
  }
  return [...codes];
}

test('every reason code has an English message', () => {
  const en = require('../../packages/catalogs/en.json');
  const codes = reasonCodes();
  expect(codes.length).toBeGreaterThan(5);
  expect(codes.filter((c) => typeof en.errors[c] !== 'string')).toEqual([]);
});
