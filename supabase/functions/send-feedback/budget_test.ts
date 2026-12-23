import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { RUN_BUDGET_MS, runBudget } from './budget.ts';

Deno.test('the run budget is 20 seconds from the request', () => {
  assertEquals(RUN_BUDGET_MS, 20_000);
  let now = 1_000;
  const b = runBudget(1_000, RUN_BUDGET_MS, () => now);
  assertEquals(b.left(), 20_000);
  now = 15_000;
  assertEquals(b.left(), 6_000);
  now = 21_000;
  assertEquals(b.left(), 0);
});

Deno.test('a step past the deadline is not started: timeout', async () => {
  let started = 0;
  const b = runBudget(0, 20_000, () => 20_000);
  const step = () => {
    started++;
    return Promise.resolve(ok(1));
  };
  assertEquals(await b.run(step), err('timeout'));
  assertEquals(started, 0);
});

Deno.test('a step within the budget answers as it is', async () => {
  const b = runBudget(0, 20_000, () => 5_000);
  assertEquals(await b.run(() => Promise.resolve(ok('x'))), ok('x'));
  assertEquals(await b.run(() => Promise.resolve(err('network'))), err('network'));
});

Deno.test('a step that runs past the deadline answers timeout at the deadline', async () => {
  const at = Date.now();
  const b = runBudget(at, 30, Date.now);
  const never = () => new Promise<Result<number>>(() => {});
  assertEquals(await b.run(never), err('timeout'));
  const waited = Date.now() - at;
  // The timer fires once the 30 ms are up, not much later.
  assertEquals(waited >= 25 && waited < 1_000, true, `waited ${waited} ms`);
});
