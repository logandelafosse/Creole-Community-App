import fs from 'node:fs';
import path from 'node:path';

import { PROFESSIONS } from '../index';

const en = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../../catalogs/en.json'), 'utf8'),
) as { profile: { professions: Record<string, string> } };
const dir = path.join(__dirname, '../../../../supabase/migrations');

/** The codes in the newest migration that writes the check on a profile's professions. */
function inDatabase(): string[] {
  const lists = fs
    .readdirSync(dir)
    .sort()
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .flatMap((sql) => sql.match(/professions <@ array\[([^\]]+)\]/)?.[1] ?? []);
  return [...(lists.at(-1) ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1] ?? '');
}

describe('PROFESSIONS', () => {
  it('is the list the database keeps', () => {
    expect([...PROFESSIONS].sort()).toEqual(inDatabase().sort());
    expect(new Set(PROFESSIONS).size).toBe(PROFESSIONS.length);
  });

  it('has a name for each, and no name for anything else', () => {
    expect(Object.keys(en.profile.professions).sort()).toEqual([...PROFESSIONS].sort());
  });
});
