import fs from 'node:fs';
import path from 'node:path';

import { DELETION_GRACE_DAYS } from '../index';

// The database's identity.deletion_grace_days and the client's DELETION_GRACE_DAYS
// (shown before a deletion is requested) must agree: read every value the
// migrations give it (the seeded row and each fallback).
test('DELETION_GRACE_DAYS matches identity.deletion_grace_days in the migrations', () => {
  const dir = path.resolve(__dirname, '../../../../supabase/migrations');
  const sql = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
  const seeded = [...sql.matchAll(/'identity\.deletion_grace_days',\s*'(\d+)'/g)].map((m) =>
    Number(m[1]),
  );
  const fallbacks = [
    ...sql.matchAll(/config_int\('identity\.deletion_grace_days',\s*(\d+)\)/g),
  ].map((m) => Number(m[1]));
  expect(seeded.length).toBeGreaterThan(0);
  expect(fallbacks.length).toBeGreaterThan(0);
  expect(new Set([...seeded, ...fallbacks, DELETION_GRACE_DAYS])).toEqual(
    new Set([DELETION_GRACE_DAYS]),
  );
});
