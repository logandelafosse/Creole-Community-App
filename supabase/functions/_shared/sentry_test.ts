import { assertEquals } from '@std/assert';
import { isListed, metricsEnvelope, parseDsn, type Metric } from './sentry.ts';

const NOW = new Date('2026-12-28T12:00:00Z');
const good: Metric = { name: 'goal.good', value: 9, words: { goal: 'outbox_fresh' } };

Deno.test('a DSN gives the host, project and public key', () => {
  assertEquals(parseDsn('https://abc123@o42.ingest.us.sentry.io/99'), {
    publicKey: 'abc123',
    origin: 'https://o42.ingest.us.sentry.io',
    project: '99',
  });
  for (const bad of ['', 'abc', 'http://a@b/1', 'https://abc@host/', 'https://host/1']) {
    assertEquals(parseDsn(bad), null);
  }
});

Deno.test('listed numbers go as one trace_metric item, with the environment', () => {
  const { body, refused } = metricsEnvelope(
    [good, { name: 'health.failing', value: 0 }],
    'dev',
    NOW,
  );
  assertEquals(refused, 0);
  const [header, item, payload, ...rest] = (body ?? '').split('\n').map((l) => JSON.parse(l));
  assertEquals(rest, []);
  assertEquals(header, { sent_at: '2026-12-28T12:00:00.000Z' });
  assertEquals(item, {
    type: 'trace_metric',
    item_count: 2,
    content_type: 'application/vnd.sentry.items.trace-metric+json',
  });
  assertEquals(payload.version, 2);
  const [first, second] = payload.items;
  assertEquals(/^[0-9a-f]{32}$/.test(first.trace_id), true);
  assertEquals(first, {
    timestamp: 1798459200,
    trace_id: first.trace_id,
    name: 'goal.good',
    type: 'counter',
    value: 9,
    attributes: {
      'sentry.environment': { value: 'dev', type: 'string' },
      goal: { value: 'outbox_fresh', type: 'string' },
    },
  });
  assertEquals([second.name, second.type, second.value], ['health.failing', 'gauge', 0]);
});

Deno.test('nothing about a member goes out, under any name', () => {
  const secrets = [
    'marie@example.com',
    'Marie Laveau',
    'marie_laveau',
    '3f2b8c1e-6a7d-4e5f-9b0a-1c2d3e4f5a6b',
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.'),
    'What I wrote in my post',
    '504-555-0100',
  ];
  const tries = secrets.flatMap((s): Metric[] => [
    { ...good, words: { goal: s } },
    { ...good, words: { goal: 'outbox_fresh', account: s } },
    { ...good, words: { goal: 'outbox_fresh', [s]: 'x' } },
    { name: 'health.failing', value: 1, words: { note: s } },
    { ...good, name: s as Metric['name'] },
  ]);
  assertEquals(tries.filter(isListed), []);
  assertEquals(metricsEnvelope(tries, 'dev', NOW), { body: null, refused: tries.length });

  // One bad number does not hold back a good one, and leaves no trace of itself.
  const { body, refused } = metricsEnvelope([...tries, good], 'dev', NOW);
  assertEquals(refused, tries.length);
  assertEquals(JSON.parse((body ?? '').split('\n')[1] ?? '').item_count, 1);
  for (const s of secrets) {
    assertEquals((body ?? '').includes(s), false);
    assertEquals(metricsEnvelope([good], s, NOW).body?.includes(s), false);
  }
});

Deno.test('a number needs its word, a name of its own and a real value', () => {
  assertEquals(isListed(good), true);
  assertEquals(isListed({ name: 'goal.good', value: 1 }), false);
  assertEquals(isListed({ name: 'toString' as Metric['name'], value: 1 }), false);
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, '9' as unknown as number]) {
    assertEquals(isListed({ ...good, value }), false);
  }
});
