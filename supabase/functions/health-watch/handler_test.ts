import { assertEquals, assertStringIncludes } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import type { Metric } from '../_shared/sentry.ts';
import {
  describe,
  handle,
  parse,
  type Alert,
  type GoalDay,
  type HealthWatchAdapter,
  type MailAlert,
  type PhoneMessage,
  type Taken,
} from './handler.ts';

const alert = (over: Partial<Alert> = {}): Alert => ({
  check_key: 'outbox_lag',
  resolved: false,
  level: 'page',
  detail: 'lag_seconds',
  observed: 660,
  items: 3,
  runbook: 'docs/runbook/outbox-lag.md',
  opened_at: '2026-12-24T20:00:00Z',
  phone_due: true,
  mail_due: true,
  repeated: false,
  ...over,
});
const ticket = (over: Partial<Alert> = {}): Alert =>
  alert({
    check_key: 'job_media_cleanup',
    level: 'ticket',
    detail: 'failed_runs',
    observed: 1,
    items: 1,
    runbook: 'docs/runbook/job-failure.md',
    ...over,
  });

interface Fake extends HealthWatchAdapter {
  phone: PhoneMessage[];
  mail: MailAlert[];
  marked: Taken[];
  checkIns: string[];
  finished: unknown[];
  metrics: Metric[];
  givenBack: GoalDay[];
  logged: string[];
}

function fake(due: Result<Alert[]>, over: Partial<HealthWatchAdapter> = {}): Fake {
  const f: Fake = {
    phone: [],
    mail: [],
    marked: [],
    checkIns: [],
    finished: [],
    metrics: [],
    givenBack: [],
    logged: [],
    environment: 'dev',
    phoneOn: true,
    mailOn: true,
    now: () => new Date('2026-12-24T20:00:00Z'),
    numbersMs: 1000,
    logTest: () => void f.logged.push('test'),
    startRun: () => Promise.resolve(ok(7)),
    alerts: () => Promise.resolve(due),
    mark: (taken) => {
      f.marked.push(...taken);
      return Promise.resolve(ok(taken.length));
    },
    sendPhone: (m) => {
      f.phone.push(m);
      return Promise.resolve(ok(null));
    },
    sendMail: (m) => {
      f.mail.push(m);
      return Promise.resolve(ok(null));
    },
    checkIn: (status) => {
      f.checkIns.push(status);
      return Promise.resolve(ok(null));
    },
    takeGoalDays: () => Promise.resolve(ok([])),
    giveBackGoalDays: (days) => {
      f.givenBack.push(...days);
      return Promise.resolve(ok(days.length));
    },
    sendMetrics: (metrics) => {
      f.metrics.push(...metrics);
      return Promise.resolve(ok(null));
    },
    finishRun: (id, status, stats, error) => {
      f.finished.push([id, status, stats, error]);
      return Promise.resolve(ok(null));
    },
    ...over,
  };
  return f;
}
const run = { test: false };

Deno.test('parse takes no body or a test flag', () => {
  assertEquals(parse(null), ok({ test: false }));
  assertEquals(parse({}), ok({ test: false }));
  assertEquals(parse({ test: true }), ok({ test: true }));
  assertEquals(parse({ test: 'yes' }), err('invalid'));
  assertEquals(parse([]), err('invalid'));
});

const took = (check_key: string, phone: boolean, mail: boolean, resolved = false): Taken => ({
  check_key,
  resolved,
  phone,
  mail,
});

Deno.test('a quiet run sends nothing and checks in', async () => {
  const f = fake(ok([]));
  assertEquals(await handle(run, f), ok({ failing: 0, phone: 0, mail: 0 }));
  assertEquals([f.phone, f.mail, f.marked], [[], [], []]);
  assertEquals(f.checkIns, ['ok']);
  assertEquals(f.finished, [
    [7, 'ok', { failing: 0, phone: 0, mail: 0, channels: 2, metrics: 1 }, undefined],
  ]);
});

Deno.test('a page goes to the phone, urgent, and to mail; a ticket goes to mail only', async () => {
  const f = fake(ok([alert(), ticket()]));
  assertEquals(await handle(run, f), ok({ failing: 2, phone: 1, mail: 2 }));
  assertEquals(f.phone, [
    {
      title: 'Nouzòt dev: outbox_lag is failing',
      body: 'outbox_lag: lag_seconds, 11 min',
      urgent: true,
      page: 'docs/runbook/outbox-lag.md',
    },
  ]);
  assertEquals(
    f.mail.map((m) => [m.title, m.key]),
    [
      ['Nouzòt dev: outbox_lag: lag_seconds, 11 min', 'outbox_lag:page:2026-12-24T20:00:00Z'],
      [
        'Nouzòt dev: job_media_cleanup: failed_runs, 1',
        'job_media_cleanup:ticket:2026-12-24T20:00:00Z',
      ],
    ],
  );
  assertEquals(f.marked, [took('outbox_lag', true, true), took('job_media_cleanup', false, true)]);
});

Deno.test('a channel that is not due is not told again', async () => {
  const f = fake(
    ok([alert({ mail_due: false, repeated: true }), ticket({ phone_due: true, mail_due: false })]),
  );
  assertEquals(await handle(run, f), ok({ failing: 2, phone: 1, mail: 0 }));
  assertEquals(f.phone.length, 1);
  assertStringIncludes(f.phone[0]?.body ?? '', '(still failing)');
  assertEquals(f.marked, [took('outbox_lag', true, false)]);
});

Deno.test('without mail, tickets go to the phone in one quiet message', async () => {
  const f = fake(ok([ticket(), ticket({ check_key: 'sync_sources' })]), { mailOn: false });
  assertEquals(await handle(run, f), ok({ failing: 2, phone: 2, mail: 0 }));
  assertEquals(f.phone.length, 1);
  assertEquals(f.phone[0]?.urgent, false);
  assertEquals(f.phone[0]?.title, 'Nouzòt dev: 2 checks need a look');
  assertEquals(f.phone[0]?.page, 'docs/runbook/README.md');
  assertEquals(f.checkIns, []);
});

Deno.test('a ticket mail refuses goes to the phone, and stays due for mail', async () => {
  const f = fake(ok([ticket()]), { sendMail: () => Promise.resolve(err('bad_dsn')) });
  await handle(run, f);
  assertEquals(f.phone[0]?.title, 'Nouzòt dev: job_media_cleanup needs a look');
  assertEquals(f.marked, [took('job_media_cleanup', true, false)]);
  assertEquals(f.finished, [
    [7, 'failed', { failing: 1, phone: 1, mail: 0, channels: 2, metrics: 1 }, 'mail:bad_dsn'],
  ]);
  // The next run: the phone had it, mail has not.
  const next = fake(ok([ticket({ phone_due: false, repeated: true })]), {
    sendMail: () => Promise.resolve(err('bad_dsn')),
  });
  await handle(run, next);
  assertEquals([next.phone, next.marked], [[], []]);
});

Deno.test('a page the phone refuses is marked for mail only', async () => {
  const f = fake(ok([alert()]), { sendPhone: () => Promise.resolve(err('http_429')) });
  assertEquals(await handle(run, f), ok({ failing: 1, phone: 0, mail: 1 }));
  assertEquals(f.marked, [took('outbox_lag', false, true)]);
  assertEquals(f.finished, [
    [7, 'failed', { failing: 1, phone: 0, mail: 1, channels: 2, metrics: 1 }, 'phone:http_429'],
  ]);
  assertEquals(f.checkIns, ['ok']);
});

Deno.test(
  'fine again: the phone is told if it was told of the failure; mail never is',
  async () => {
    const f = fake(
      ok([
        alert({ resolved: true, mail_due: false }),
        ticket({ resolved: true, mail_due: false, phone_due: false }),
      ]),
    );
    assertEquals(await handle(run, f), ok({ failing: 0, phone: 1, mail: 0 }));
    assertEquals(
      f.phone.map((m) => [m.title, m.body, m.urgent]),
      [['Nouzòt dev: outbox_lag is fine again', 'outbox_lag: fine again', false]],
    );
    assertEquals(f.mail, []);
    assertEquals(f.marked, [
      took('outbox_lag', true, false, true),
      took('job_media_cleanup', false, false, true),
    ]);
  },
);

Deno.test('a fine-again the phone refuses stays open for the next run', async () => {
  const resolved = ok([alert({ resolved: true, mail_due: false })]);
  const f = fake(resolved, { sendPhone: () => Promise.resolve(err('timeout')) });
  await handle(run, f);
  assertEquals(f.marked, []);
  const off = fake(resolved, { phoneOn: false });
  await handle(run, off);
  assertEquals(off.marked, [took('outbox_lag', false, false, true)]);
});

Deno.test('a new failure no channel took makes the check-in an error', async () => {
  const refuse = {
    sendPhone: () => Promise.resolve(err('http_429')),
    sendMail: () => Promise.resolve(err('http_429')),
  };
  const f = fake(ok([alert()]), refuse);
  await handle(run, f);
  assertEquals([f.marked, f.checkIns], [[], ['error']]);
  const heardBefore = fake(ok([alert({ repeated: true })]), refuse);
  await handle(run, heardBefore);
  assertEquals(heardBefore.checkIns, ['ok']);
});

Deno.test('with no phone, mail takes the pages', async () => {
  const f = fake(ok([alert()]), { phoneOn: false });
  assertEquals(await handle(run, f), ok({ failing: 1, phone: 0, mail: 1 }));
  assertEquals(f.phone, []);
  assertEquals(f.marked, [took('outbox_lag', false, true)]);
});

Deno.test('with no channel the run fails, and nothing is marked', async () => {
  const f = fake(ok([alert()]), { phoneOn: false, mailOn: false });
  await handle(run, f);
  assertEquals(f.marked, []);
  assertEquals(f.finished, [
    [7, 'failed', { failing: 1, phone: 0, mail: 0, channels: 0, metrics: 0 }, 'no_channel'],
  ]);
});

Deno.test('when the checks cannot be read, the run fails and Sentry hears an error', async () => {
  const f = fake(err('timeout'));
  assertEquals(await handle(run, f), err('timeout'));
  assertEquals(f.checkIns, ['error']);
  assertEquals(f.finished, [[7, 'failed', {}, 'alerts:timeout']]);

  const down = fake(ok([]), { startRun: () => Promise.resolve(err('network')) });
  assertEquals(await handle(run, down), err('network'));
  assertEquals(down.checkIns, ['error']);
});

Deno.test('a mark or check-in that fails fails the run', async () => {
  const f = fake(ok([alert()]), {
    mark: () => Promise.resolve(err('unknown')),
    checkIn: () => Promise.resolve(err('http_500')),
  });
  await handle(run, f);
  assertEquals(f.finished, [
    [
      7,
      'failed',
      { failing: 1, phone: 1, mail: 1, channels: 2, metrics: 1 },
      'mark:unknown,check_in:http_500',
    ],
  ]);
});

const yesterday: GoalDay = { day: '2026-12-23', sli: 'outbox_fresh', good: 9, total: 10 };
const quiet = { failing: 0, phone: 0, mail: 0, channels: 2 };

Deno.test('Sentry gets how many checks fail, and each goal day not sent yet', async () => {
  const f = fake(ok([alert(), alert({ resolved: true })]), {
    takeGoalDays: () => Promise.resolve(ok([yesterday])),
  });
  await handle(run, f);
  assertEquals(f.metrics, [
    { name: 'health.failing', value: 1 },
    { name: 'goal.good', value: 9, words: { goal: 'outbox_fresh' } },
    { name: 'goal.total', value: 10, words: { goal: 'outbox_fresh' } },
  ]);
  assertEquals(f.givenBack, []);
});

Deno.test('numbers Sentry refuses are given back, and the run is still fine', async () => {
  const sending = (code: string) =>
    fake(ok([]), {
      takeGoalDays: () => Promise.resolve(ok([yesterday])),
      sendMetrics: () => Promise.resolve(err(code)),
    });
  for (const code of ['http_429', 'http_403', 'bad_dsn']) {
    const refused = sending(code);
    assertEquals(await handle(run, refused), ok({ failing: 0, phone: 0, mail: 0 }));
    assertEquals(refused.givenBack, [yesterday]);
    assertEquals(refused.checkIns, ['ok']);
    assertEquals(refused.finished, [[7, 'ok', { ...quiet, metrics: 0 }, undefined]]);
  }
  // Sentry may have counted these, so they are not sent again.
  for (const code of ['timeout', 'network', 'http_502', 'http_504', 'not_listed']) {
    const unsure = sending(code);
    await handle(run, unsure);
    assertEquals(unsure.givenBack, []);
    assertEquals(unsure.finished, [[7, 'ok', { ...quiet, metrics: 0 }, undefined]]);
  }
});

Deno.test('numbers that hang or break never hold up the run', async () => {
  for (const takeGoalDays of [
    () => new Promise<Result<GoalDay[]>>(() => {}),
    () => Promise.reject(new Error('broken')),
  ]) {
    const f = fake(ok([alert()]), { numbersMs: 5, takeGoalDays });
    assertEquals(await handle(run, f), ok({ failing: 1, phone: 1, mail: 1 }));
    assertEquals(f.checkIns, ['ok']);
    assertEquals(f.finished, [
      [7, 'ok', { failing: 1, phone: 1, mail: 1, channels: 2, metrics: 0 }, undefined],
    ]);
  }
});

Deno.test('when the goal days cannot be read, the rest still goes', async () => {
  const f = fake(ok([]), { takeGoalDays: () => Promise.resolve(err('network')) });
  await handle(run, f);
  assertEquals(f.metrics, [{ name: 'health.failing', value: 0 }]);
  assertEquals(f.finished, [[7, 'ok', { ...quiet, metrics: 0 }, undefined]]);
});

Deno.test('without Sentry no goal day is taken', async () => {
  let taken = 0;
  const f = fake(ok([]), {
    mailOn: false,
    takeGoalDays: () => {
      taken += 1;
      return Promise.resolve(ok([yesterday]));
    },
  });
  await handle(run, f);
  assertEquals([taken, f.metrics], [0, []]);
});

Deno.test('a test reaches every channel, records no run and marks nothing', async () => {
  const f = fake(ok([alert()]));
  assertEquals(await handle({ test: true }, f), ok({ phone: 'ok', mail: 'ok', check_in: 'ok' }));
  assertEquals(f.phone[0]?.title, 'Nouzòt dev: test alert');
  assertEquals(f.mail.length, 1);
  assertEquals([f.marked, f.finished, f.metrics, f.logged], [[], [], [], ['test']]);
});

Deno.test('a test says which channel is off or refused', async () => {
  const f = fake(ok([]), { mailOn: false, sendPhone: () => Promise.resolve(err('http_403')) });
  assertEquals(
    await handle({ test: true }, f),
    ok({ phone: 'http_403', mail: 'off', check_in: 'off' }),
  );
});

Deno.test('ages read as minutes, hours or days; counts stay counts', () => {
  const says = (detail: string, observed: number | null) =>
    describe({ check_key: 'x', resolved: false, repeated: false, detail, observed });
  assertEquals(says('since_last_run', 90), 'x: since_last_run, 90 s');
  assertEquals(says('since_last_run', 660), 'x: since_last_run, 11 min');
  assertEquals(says('never_ran', 100_000), 'x: never_ran, 28 h');
  assertEquals(says('oldest_open_seconds', 259_200), 'x: oldest_open_seconds, 3 days');
  assertEquals(says('failed_runs', 3), 'x: failed_runs, 3');
  assertEquals(says('no_runs', null), 'x: no_runs');
});
