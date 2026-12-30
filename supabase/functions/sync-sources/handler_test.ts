import { assertEquals } from '@std/assert';
import { err } from '../_shared/result.ts';
import { spec } from './handler.ts';

const parsed = (body: unknown) => {
  const input = spec.parse(body);
  if (!input.ok) return input.code;
  if ('feed_id' in input.value) return 'feed';
  return 'export_url' in input.value ? 'import' : 'events';
};
const source_key = 'jou_jordi';
const feed_url = 'https://example.com/feed/';
const feed = { feed_id: '3f0c1a52-7d7e-4c39-9a51-0a4c0f6a1b2c', feed_url, adapter: 'rss' };

Deno.test('the spec runs from cron or the server, for a feed, an import or an events feed', () => {
  assertEquals(spec.name, 'sync-sources');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(parsed(feed), 'feed');
  assertEquals(parsed({ source_key, export_url: 'https://example.com/x' }), 'import');
  assertEquals(parsed({ source_key, events_url: 'https://example.com/e.ics' }), 'events');
});

Deno.test('a request that is none of them is refused', () => {
  for (const bad of [null, [], {}, { source_key }, { source_key, events_url: null }]) {
    assertEquals(spec.parse(bad), err('invalid'), JSON.stringify(bad));
  }
  assertEquals(
    spec.parse({ source_key: 'Bad Key', events_url: 'https://e.com/e.ics' }),
    err('invalid'),
  );
  assertEquals(spec.parse({ source_key, feed_url }), err('invalid'), 'a feed goes by its feed_id');
});
