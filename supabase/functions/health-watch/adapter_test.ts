import { assertEquals } from '@std/assert';
import { err, ok } from '../_shared/result.ts';
import { makeAdapter, type WatchDeps } from './adapter.ts';

const DSN = 'https://abc123@o42.ingest.us.sentry.io/99';
const TOPIC = ['nouzot', 'dev', 'test'].join('-');

interface Sent {
  url: string;
  headers: Headers;
  body: string;
}

function setup(over: Partial<WatchDeps> = {}, status = 200) {
  const sent: Sent[] = [];
  const logs: unknown[] = [];
  const adapter = makeAdapter({
    service: () => Promise.resolve({ data: null, error: null }),
    environment: 'dev',
    ntfyTopic: TOPIC,
    ntfyToken: undefined,
    sentryDsn: DSN,
    fetch: (url, init) => {
      sent.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: String(init?.body),
      });
      return Promise.resolve(new Response('{}', { status }));
    },
    now: () => new Date('2026-12-24T20:00:00Z'),
    log: (...args) => logs.push(args),
    ...over,
  });
  return { adapter, sent, logs };
}

const message = { title: 'T', body: 'B', urgent: true, page: 'docs/runbook/alerts.md' };
const mail = {
  title: 'T',
  key: 'outbox_lag:page:x',
  alert: {
    check_key: 'outbox_lag',
    level: 'page' as const,
    detail: 'lag_seconds',
    observed: 660,
    items: 3,
    runbook: 'docs/runbook/outbox-lag.md',
  },
};

Deno.test('a phone message keeps the topic in the body, out of the address', async () => {
  const { adapter, sent } = setup();
  assertEquals(await adapter.sendPhone(message), ok(null));
  assertEquals(sent[0]?.url, 'https://ntfy.sh');
  assertEquals(sent[0]?.headers.get('authorization'), null);
  assertEquals(JSON.parse(sent[0]?.body ?? ''), {
    topic: TOPIC,
    title: 'T',
    message: 'B',
    priority: 5,
    click:
      'https://github.com/logandelafosse/Creole-Community-App/blob/main/docs/runbook/alerts.md',
  });
});

Deno.test('a quiet message has a low priority, and a token is sent when set', async () => {
  const { adapter, sent } = setup({ ntfyToken: 'tk' });
  await adapter.sendPhone({ ...message, urgent: false });
  assertEquals(JSON.parse(sent[0]?.body ?? '').priority, 2);
  assertEquals(sent[0]?.headers.get('authorization'), 'Bearer tk');
});

Deno.test('mail is one Sentry event with codes and counts', async () => {
  const { adapter, sent } = setup();
  assertEquals(await adapter.sendMail(mail), ok(null));
  assertEquals(sent[0]?.url, 'https://o42.ingest.us.sentry.io/api/99/envelope/');
  const lines = (sent[0]?.body ?? '').split('\n').map((l) => JSON.parse(l));
  assertEquals(lines.length, 3);
  assertEquals(lines[1], { type: 'event' });
  assertEquals(lines[0].event_id, lines[2].event_id);
  assertEquals(lines[2].level, 'fatal');
  assertEquals(lines[2].environment, 'dev');
  assertEquals(lines[2].fingerprint, ['health-watch', 'dev', mail.key]);
  assertEquals(lines[2].tags, { check: 'outbox_lag', alert_level: 'page', code: 'lag_seconds' });
});

Deno.test('a check-in names the environment and makes the monitor', async () => {
  const { adapter, sent } = setup();
  assertEquals(await adapter.checkIn('ok'), ok(null));
  assertEquals(sent[0]?.url, 'https://o42.ingest.us.sentry.io/api/99/cron/health-watch/abc123/');
  const body = JSON.parse(sent[0]?.body ?? '');
  assertEquals([body.status, body.environment], ['ok', 'dev']);
  assertEquals(body.monitor_config.schedule, { type: 'interval', value: 5, unit: 'minute' });
});

Deno.test('unset secrets turn a channel off; an unreadable DSN fails instead', async () => {
  const off = setup({ ntfyTopic: undefined, sentryDsn: ' ' }).adapter;
  assertEquals([off.phoneOn, off.mailOn], [false, false]);
  const { adapter, sent } = setup({ sentryDsn: 'oops' });
  assertEquals(adapter.mailOn, true);
  assertEquals(await adapter.sendMail(mail), err('bad_dsn'));
  assertEquals(await adapter.checkIn('ok'), err('bad_dsn'));
  assertEquals(await adapter.sendMetrics([{ name: 'health.failing', value: 0 }]), err('bad_dsn'));
  assertEquals(sent, []);
});

Deno.test('a refusal or an outage is a code, and logs name no topic or key', async () => {
  const refused = setup({}, 429);
  assertEquals(await refused.adapter.sendPhone(message), err('http_429'));
  assertEquals(refused.logs, [['error', 'alert_not_sent', { channel: 'ntfy', code: 'http_429' }]]);
  const down = setup({ fetch: () => Promise.reject(new TypeError('dns')) });
  assertEquals(await down.adapter.checkIn('ok'), err('network'));
});

Deno.test('mark passes on what each channel took', async () => {
  const calls: unknown[] = [];
  const { adapter } = setup({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: 1, error: null });
    },
  });
  const taken = [{ check_key: 'outbox_lag', resolved: false, phone: true, mail: false }];
  assertEquals(await adapter.mark(taken), ok(1));
  assertEquals(calls, [['mark_alerts', { sent: taken }]]);
});

Deno.test('numbers go to Sentry in one request; one not on the list stays here', async () => {
  const { adapter, sent, logs } = setup();
  const failing = { name: 'health.failing' as const, value: 2 };
  const unknown = { name: 'goal.good' as const, value: 1, words: { goal: 'not_a_goal' } };
  assertEquals(await adapter.sendMetrics([failing, unknown]), err('not_listed'));
  assertEquals(sent.length, 1);
  assertEquals(sent[0]?.url, 'https://o42.ingest.us.sentry.io/api/99/envelope/');
  assertEquals(sent[0]?.headers.get('content-type'), 'application/x-sentry-envelope');
  assertEquals(
    sent[0]?.headers.get('x-sentry-auth'),
    'Sentry sentry_version=7, sentry_client=nouzot-health-watch/1.0, sentry_key=abc123',
  );
  const { items } = JSON.parse((sent[0]?.body ?? '').split('\n')[2] ?? '');
  assertEquals(
    items.map((i: { name: string; value: number }) => [i.name, i.value]),
    [['health.failing', 2]],
  );
  assertEquals(logs, [['error', 'metrics_not_listed', { refused: 1 }]]);
});

Deno.test('numbers Sentry refuses are a code, logged as numbers and not as an alert', async () => {
  const { adapter, logs } = setup({}, 429);
  assertEquals(await adapter.sendMetrics([{ name: 'health.failing', value: 0 }]), err('http_429'));
  assertEquals(logs, [
    ['error', 'metrics_not_sent', { channel: 'sentry_metrics', code: 'http_429' }],
  ]);
});

Deno.test('a 200 is sent, even when its answer cannot be dropped', async () => {
  const body = new ReadableStream({
    cancel: () => {
      throw new Error('reset');
    },
  });
  const { adapter } = setup({ fetch: () => Promise.resolve(new Response(body)) });
  assertEquals(await adapter.sendMetrics([{ name: 'health.failing', value: 0 }]), ok(null));
});

Deno.test('goal days are taken and given back by day and name', async () => {
  const day = { day: '2026-12-27', sli: 'outbox_fresh', good: 9, total: 10 };
  const calls: unknown[] = [];
  const { adapter } = setup({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: fn === 'take_sli_days' ? [day] : 1, error: null });
    },
  });
  assertEquals(await adapter.takeGoalDays(), ok([day]));
  assertEquals(await adapter.giveBackGoalDays([day]), ok(1));
  assertEquals(calls, [
    ['take_sli_days', {}],
    ['give_back_sli_days', { days: [{ day: '2026-12-27', sli: 'outbox_fresh' }] }],
  ]);
});
