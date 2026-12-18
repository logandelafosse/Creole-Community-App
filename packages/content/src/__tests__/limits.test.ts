import fs from 'node:fs';
import path from 'node:path';

import { MAX_POST_PHOTOS } from '../index';

// The database's content.max_photos and the client's MAX_POST_PHOTOS must agree:
// read every value the migrations give it (the seeded row and each fallback).
test('MAX_POST_PHOTOS matches content.max_photos in the migrations', () => {
  const dir = path.resolve(__dirname, '../../../../supabase/migrations');
  const sql = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
  const seeded = [...sql.matchAll(/'content\.max_photos',\s*'(\d+)'/g)].map((m) => Number(m[1]));
  const fallbacks = [...sql.matchAll(/config_int\('content\.max_photos',\s*(\d+)\)/g)].map((m) =>
    Number(m[1]),
  );
  expect(seeded.length).toBeGreaterThan(0);
  expect(fallbacks.length).toBeGreaterThan(0);
  expect(new Set([...seeded, ...fallbacks, MAX_POST_PHOTOS])).toEqual(new Set([MAX_POST_PHOTOS]));
});
