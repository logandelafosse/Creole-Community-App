// `supabase functions deploy` reads supabase/config.toml: a function without an entry
// would be deployed behind a JWT check that cron can't pass, and without the import map.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const config = fs.readFileSync(path.join(root, 'supabase', 'config.toml'), 'utf8');

const functions = fs
  .readdirSync(path.join(root, 'supabase', 'functions'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_') && d.name !== 'node_modules')
  .map((d) => d.name);

const entry = (name) => config.split(`\n[functions.${name}]\n`)[1]?.split('\n[')[0] ?? '';

test.each(functions)('%s deploys with its own caller check and the shared import map', (name) => {
  expect(entry(name)).toContain('verify_jwt = false\n');
  expect(entry(name)).toContain('import_map = "./functions/deno.json"');
});

test('config.toml names no function that is gone', () => {
  const named = [...config.matchAll(/^\[functions\.([a-z-]+)\]$/gm)].map((m) => m[1]);
  expect(named.sort()).toEqual([...functions].sort());
  expect(fs.existsSync(path.join(root, 'supabase', 'functions', 'deno.json'))).toBe(true);
});
