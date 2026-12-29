// health-watch: tells a person when a health check fails (monitoring plan M6).
// Cron calls it every 5 minutes. One run: record the run, ask the database which
// alerts are open and which channel is due for each (api.health_alerts), send,
// record what each channel took, and check in with Sentry's cron monitor, which
// alerts when the check-ins stop.
//
// Two channels, each off until its secret is set:
// - mail (Sentry): every failing check, one issue per failing period.
// - phone (ntfy): pages, at the highest priority. Tickets too, without a sound,
//   when mail is off or refused them.
// The phone is told that a check is fine again only if it was told of the
// failure. What a channel refuses stays due for that channel, so the next run
// tries again, and the run is recorded as failed. So is a run with no channel:
// nobody would hear of a failure.
//
// It also sends Sentry the numbers to chart and alert on: how many checks fail now, and,
// once a day, each goal's counts for the days rolled up that morning (ops.sli_daily).
// Alerts come first: numbers Sentry doesn't take never make a run fail, they only show as
// "metrics": 0 in the run's record.
//
// With {"test": true} it sends one test alert to every channel instead, and writes one warning,
// which must show in Sentry's logs.
// The words here are for the operator, in English, so they don't come from the
// catalog. They hold check names, codes and counts, never member data.

import { err, ok, type Result } from '../_shared/result.ts';
import type { Metric } from '../_shared/sentry.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface Alert {
  check_key: string;
  /** The check passes again. */
  resolved: boolean;
  level: 'page' | 'ticket';
  detail: string;
  observed: number | null;
  items: number | null;
  /** Repo path of the page that says what to do. */
  runbook: string;
  opened_at: string;
  /** This channel has not been told, or not for the level's repeat time. */
  phone_due: boolean;
  mail_due: boolean;
  /** A channel was told before. */
  repeated: boolean;
}

/** What each channel took of one alert. */
export interface Taken {
  check_key: string;
  resolved: boolean;
  phone: boolean;
  mail: boolean;
}

export interface PhoneMessage {
  title: string;
  body: string;
  urgent: boolean;
  /** Repo path the notification opens. */
  page: string;
}

export interface MailAlert {
  title: string;
  /** Alerts with the same key are one Sentry issue, so one mail. */
  key: string;
  alert: Pick<Alert, 'check_key' | 'level' | 'detail' | 'observed' | 'items' | 'runbook'>;
}

/** One goal's counts for one day, as api.take_sli_days() gives them. */
export interface GoalDay {
  day: string;
  sli: string;
  good: number;
  total: number;
}

/** off: the channel's secret is not set. */
export type Sent = 'ok' | 'off' | (string & Record<never, never>);

export interface HealthWatchAdapter {
  /** dev or prod, shown in every alert. */
  environment: string;
  phoneOn: boolean;
  mailOn: boolean;
  now(): Date;
  /** How long the numbers may take before the run ends without them. */
  numbersMs: number;
  /** Writes the warning of a test. */
  logTest(): void;
  startRun(): Promise<Result<number>>;
  alerts(): Promise<Result<Alert[]>>;
  mark(taken: Taken[]): Promise<Result<number>>;
  sendPhone(message: PhoneMessage): Promise<Result<null>>;
  sendMail(alert: MailAlert): Promise<Result<null>>;
  /** Tells Sentry's cron monitor this run happened. */
  checkIn(status: 'ok' | 'error'): Promise<Result<null>>;
  /** The goal days not sent yet. They count as sent from here on. */
  takeGoalDays(): Promise<Result<GoalDay[]>>;
  /** The next run takes these again. */
  giveBackGoalDays(days: GoalDay[]): Promise<Result<number>>;
  /** not_listed: the rest was sent, and some may not be (METRICS in _shared/sentry.ts). */
  sendMetrics(metrics: Metric[]): Promise<Result<null>>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: Record<string, number>,
    error?: string,
  ): Promise<Result<null>>;
}

export interface HealthWatchInput {
  test: boolean;
}

export type HealthWatchOutput =
  { failing: number; phone: number; mail: number } | { phone: Sent; mail: Sent; check_in: Sent };

export function parse(body: unknown): Result<HealthWatchInput> {
  if (body === null) return ok({ test: false });
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  const test = (body as { test?: unknown }).test ?? false;
  return typeof test === 'boolean' ? ok({ test }) : err('invalid');
}

/** Codes from api.health_checks() whose number is an age in seconds. */
const AGES = /_seconds$|^(since_last_run|never_ran)$/;

function duration(seconds: number): string {
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86_400)} days`;
}

/** One line about a check: "outbox_lag: lag_seconds, 11 min". */
export function describe(
  a: Pick<Alert, 'check_key' | 'resolved' | 'detail' | 'observed' | 'repeated'>,
): string {
  if (a.resolved) return `${a.check_key}: fine again`;
  const seen =
    a.observed === null
      ? ''
      : `, ${AGES.test(a.detail) ? duration(a.observed) : String(a.observed)}`;
  return `${a.check_key}: ${a.detail}${seen}${a.repeated ? ' (still failing)' : ''}`;
}

const INDEX = 'docs/runbook/README.md';

/** One phone message for a group of alerts, or null when there are none. */
export function phoneMessage(
  environment: string,
  alerts: readonly Alert[],
  kind: 'page' | 'ticket' | 'resolved',
): PhoneMessage | null {
  const first = alerts[0];
  if (!first) return null;
  const n = alerts.length;
  const one = n === 1;
  const what = {
    page: one ? `${first.check_key} is failing` : `${n} urgent checks are failing`,
    ticket: one ? `${first.check_key} needs a look` : `${n} checks need a look`,
    resolved: one ? `${first.check_key} is fine again` : `${n} checks are fine again`,
  }[kind];
  return {
    title: `Nouzòt ${environment}: ${what}`,
    body: alerts.map(describe).join('\n'),
    urgent: kind === 'page',
    page: one ? first.runbook : INDEX,
  };
}

async function sendTest(adapter: HealthWatchAdapter): Promise<Result<HealthWatchOutput>> {
  adapter.logTest();
  const { environment } = adapter;
  const at = adapter.now().toISOString();
  const title = `Nouzòt ${environment}: test alert`;
  const sent = async (on: boolean, send: () => Promise<Result<null>>): Promise<Sent> => {
    if (!on) return 'off';
    const done = await send();
    return done.ok ? 'ok' : done.code;
  };
  const [phone, mail, check_in] = await Promise.all([
    sent(adapter.phoneOn, () =>
      adapter.sendPhone({
        title,
        body: 'This is a test. Nothing is wrong.',
        urgent: true,
        page: 'docs/runbook/alerts.md',
      }),
    ),
    sent(adapter.mailOn, () =>
      adapter.sendMail({
        title,
        key: `test:${at}`,
        alert: {
          check_key: 'test',
          level: 'ticket',
          detail: 'test',
          observed: null,
          items: null,
          runbook: 'docs/runbook/alerts.md',
        },
      }),
    ),
    sent(adapter.mailOn, () => adapter.checkIn('ok')),
  ]);
  return ok({ phone, mail, check_in });
}

/** Codes that say Sentry did not take the numbers. After any other, it may have. */
const REFUSED = /^(bad_dsn|http_4\d\d)$/;

async function sendNumbers(adapter: HealthWatchAdapter, failing: number): Promise<boolean> {
  const taken = await adapter.takeGoalDays();
  const days = taken.ok ? taken.value : [];
  const sent = await adapter.sendMetrics([
    { name: 'health.failing', value: failing },
    ...days.flatMap(({ sli, good, total }): Metric[] => [
      { name: 'goal.good', value: good, words: { goal: sli } },
      { name: 'goal.total', value: total, words: { goal: sli } },
    ]),
  ]);
  // A day counted twice can't be undone, so only a sure refusal is sent again.
  if (!sent.ok && REFUSED.test(sent.code) && days.length > 0) await adapter.giveBackGoalDays(days);
  return taken.ok && sent.ok;
}

/** Sends the run's numbers, within numbersMs. True when Sentry took them all. */
async function numbersSent(adapter: HealthWatchAdapter, failing: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), adapter.numbersMs);
  });
  try {
    return await Promise.race([sendNumbers(adapter, failing).catch(() => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function handle(
  input: HealthWatchInput,
  adapter: HealthWatchAdapter,
): Promise<Result<HealthWatchOutput>> {
  if (input.test) return await sendTest(adapter);

  const { environment, phoneOn, mailOn } = adapter;
  const run = await adapter.startRun();
  if (!run.ok) {
    if (mailOn) await adapter.checkIn('error');
    return run;
  }
  const due = await adapter.alerts();
  if (!due.ok) {
    if (mailOn) await adapter.checkIn('error');
    await adapter.finishRun(run.value, 'failed', {}, `alerts:${due.code}`);
    return due;
  }

  const errors: string[] = [];
  if (!phoneOn && !mailOn) errors.push('no_channel');
  const failing = due.value.filter((a) => !a.resolved);

  // Mail first, so that the phone can take the tickets it refuses.
  const mailTook = new Set<Alert>();
  const mailRefused = new Set<Alert>();
  if (mailOn) {
    await Promise.all(
      failing
        .filter((a) => a.mail_due)
        .map(async (a) => {
          const done = await adapter.sendMail({
            title: `Nouzòt ${environment}: ${describe({ ...a, repeated: false })}`,
            key: `${a.check_key}:${a.level}:${a.opened_at}`,
            alert: a,
          });
          (done.ok ? mailTook : mailRefused).add(a);
          if (!done.ok) errors.push(`mail:${done.code}`);
        }),
    );
  }

  // Phone: one message for the pages, one for the tickets, one for what is fine again.
  const phoneTook = new Set<Alert>();
  if (phoneOn) {
    const forPhone = due.value.filter((a) => a.phone_due);
    const groups = [
      ['page', forPhone.filter((a) => !a.resolved && a.level === 'page')],
      [
        'ticket',
        forPhone.filter(
          (a) => !a.resolved && a.level === 'ticket' && (!mailOn || mailRefused.has(a)),
        ),
      ],
      ['resolved', forPhone.filter((a) => a.resolved)],
    ] as const;
    for (const [kind, alerts] of groups) {
      const message = phoneMessage(environment, alerts, kind);
      if (!message) continue;
      const done = await adapter.sendPhone(message);
      if (done.ok) alerts.forEach((a) => phoneTook.add(a));
      else errors.push(`phone:${done.code}`);
    }
  }

  // A resolved alert closes once the phone heard of it, or needn't.
  const taken = due.value.flatMap((a): Taken[] => {
    const phone = phoneTook.has(a);
    const mail = mailTook.has(a);
    const closes = a.resolved && (phone || !a.phone_due || !phoneOn);
    return closes || (!a.resolved && (phone || mail))
      ? [{ check_key: a.check_key, resolved: a.resolved, phone, mail }]
      : [];
  });
  if (taken.length > 0) {
    const marked = await adapter.mark(taken);
    if (!marked.ok) errors.push(`mark:${marked.code}`);
  }

  let metrics = false;
  if (mailOn) {
    // A failure no channel took: Sentry's cron monitor is the last way to say so.
    const unheard = failing.some((a) => !a.repeated && !phoneTook.has(a) && !mailTook.has(a));
    const [checked, sent] = await Promise.all([
      adapter.checkIn(unheard ? 'error' : 'ok'),
      numbersSent(adapter, failing.length),
    ]);
    metrics = sent;
    if (!checked.ok) errors.push(`check_in:${checked.code}`);
  }

  const out = { failing: failing.length, phone: phoneTook.size, mail: mailTook.size };
  const done = await adapter.finishRun(
    run.value,
    errors.length > 0 ? 'failed' : 'ok',
    { ...out, channels: Number(phoneOn) + Number(mailOn), metrics: Number(metrics) },
    errors.length > 0 ? [...new Set(errors)].join(',') : undefined,
  );
  return done.ok ? ok(out) : done;
}

export const spec: FunctionSpec<HealthWatchInput, HealthWatchOutput, HealthWatchAdapter> = {
  name: 'health-watch',
  callers: ['cron', 'service'],
  parse,
  handle,
};
