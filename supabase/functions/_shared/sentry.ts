// Sending to Sentry, and the list of the numbers that may go there.
//
// METRICS is that list: each number's name, and the only words that may travel with it.
// A number with anything else on it is not sent. So nothing about a member (an ID, a name,
// an email, a token, what someone wrote) can go along by mistake, and a new number or word
// is added here, where a reviewer sees it.
//
// Sentry takes numbers as a "trace_metric" item in an envelope, in the shape its own kit
// sends (@sentry/core, metrics/envelope). It adds up counters and has no way to replace
// one, so whoever sends a counter must not send it twice.

import type { Logger } from './log.ts';
import type { Post } from './post.ts';
import { err, ok, type Result } from './result.ts';

export interface Dsn {
  origin: string;
  project: string;
  publicKey: string;
}

/** https://<public key>@<host>/<project id> */
export function parseDsn(dsn: string): Dsn | null {
  const m = /^https:\/\/([0-9a-f]+)@([a-z0-9.-]+)\/(\d+)$/i.exec(dsn.trim());
  return m?.[1] && m[2] && m[3]
    ? { publicKey: m[1], origin: `https://${m[2]}`, project: m[3] }
    : null;
}

export function envelopeUrl(dsn: Dsn): string {
  return `${dsn.origin}/api/${dsn.project}/envelope/`;
}

/** `client` names the sender, such as nouzot-health-watch. */
export function envelopeHeaders(dsn: Dsn, client: string): Record<string, string> {
  return {
    'content-type': 'application/x-sentry-envelope',
    'x-sentry-auth': `Sentry sentry_version=7, sentry_client=${client}/1.0, sentry_key=${dsn.publicKey}`,
  };
}

/** An envelope is one JSON value per line. */
export function envelope(...lines: unknown[]): string {
  return lines.map((line) => JSON.stringify(line)).join('\n');
}

/** The rows of ops.slis; a new one is added in both places. */
const GOALS = ['outbox_fresh', 'reminders_on_time', 'screening_timely'] as const;

/** What a person comes to do (monitoring plan, "The stories"). */
export const STORIES = [
  'sign_in',
  'home',
  'block',
  'post',
  'photo',
  'comment',
  'message',
  'going',
  'report',
  'join_group',
] as const;
export type Story = (typeof STORIES)[number];

/** refused: a rule did its job, such as a daily limit. It counts neither way. */
export const OUTCOMES = ['worked', 'failed', 'refused'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Why a story didn't work. storyCode() makes any other code `other`. */
const STORY_CODES = [
  'none',
  'other',
  'empty',
  'forbidden',
  'gone',
  'invalid',
  'leak',
  'network',
  'not_active',
  'not_found',
  'not_seen',
  'rate_limited',
  'retry',
  'rules_not_accepted',
  'still_seen',
  'timeout',
  'unauthenticated',
  'unknown',
] as const;

export function storyCode(code: string): string {
  return (STORY_CODES as readonly string[]).includes(code) ? code : 'other';
}

const SOURCES = ['robot'] as const;

const METRICS = {
  /** Events of one goal that met it, and all of them, for one day (api.take_sli_days). */
  'goal.good': { type: 'counter', words: { goal: GOALS } },
  'goal.total': { type: 'counter', words: { goal: GOALS } },
  /** Health checks failing at this run of health-watch. */
  'health.failing': { type: 'gauge', words: {} },
  /** One try of one story. */
  story: {
    type: 'counter',
    words: { story: STORIES, outcome: OUTCOMES, code: STORY_CODES, source: SOURCES },
  },
  /** How long a story that worked took, in milliseconds. */
  'story.time': {
    type: 'distribution',
    unit: 'millisecond',
    words: { story: STORIES, source: SOURCES },
  },
} as const satisfies Record<
  string,
  { type: string; unit?: string; words: Record<string, readonly string[]> }
>;

/** What KV_ENVIRONMENT may be; anything else goes as unknown. */
const ENVIRONMENTS = ['dev', 'prod'];

export function environmentWord(environment: string): string {
  return ENVIRONMENTS.includes(environment) ? environment : 'unknown';
}

export type MetricName = keyof typeof METRICS;

export interface Metric {
  name: MetricName;
  value: number;
  words?: Readonly<Record<string, string>>;
}

/** Whether METRICS allows this number with exactly these words. */
export function isListed({ name, value, words = {} }: Metric): boolean {
  if (!Object.hasOwn(METRICS, name) || !Number.isFinite(value) || value < 0) return false;
  const allowed: Record<string, readonly string[]> = METRICS[name].words;
  const wanted = Object.keys(allowed);
  return (
    Object.keys(words).length === wanted.length &&
    wanted.every((key) => allowed[key]?.includes(words[key] ?? ''))
  );
}

const text = (value: string) => ({ value, type: 'string' });

/** The listed numbers as one envelope (null when there are none), and how many were not listed. */
export function metricsEnvelope(
  metrics: readonly Metric[],
  environment: string,
  now: Date,
): { body: string | null; refused: number } {
  const listed = metrics.filter(isListed);
  const refused = metrics.length - listed.length;
  if (listed.length === 0) return { body: null, refused };
  const trace_id = crypto.randomUUID().replaceAll('-', '');
  const items = listed.map(({ name, value, words = {} }) => ({
    timestamp: now.getTime() / 1000,
    trace_id,
    name,
    type: METRICS[name].type,
    ...('unit' in METRICS[name] ? { unit: METRICS[name].unit } : {}),
    value,
    attributes: {
      'sentry.environment': text(environmentWord(environment)),
      ...Object.fromEntries(Object.entries(words).map(([key, word]) => [key, text(word)])),
    },
  }));
  const item = {
    type: 'trace_metric',
    item_count: items.length,
    content_type: 'application/vnd.sentry.items.trace-metric+json',
  };
  return { body: envelope({ sent_at: now.toISOString() }, item, { version: 2, items }), refused };
}

export interface MetricsSender {
  /** null when KV_SENTRY_DSN can't be read. */
  dsn: Dsn | null;
  environment: string;
  /** Names the sender, such as nouzot-health-watch. */
  client: string;
  post: Post;
  log: Logger;
}

/** Sends the listed numbers. not_listed: the rest was sent, and some may not be. */
export async function sendMetrics(
  { dsn, environment, client, post, log }: MetricsSender,
  metrics: readonly Metric[],
  now: Date,
): Promise<Result<null>> {
  if (!dsn) return err('bad_dsn');
  const { body, refused } = metricsEnvelope(metrics, environment, now);
  if (refused > 0) log('error', 'metrics_not_listed', { refused });
  if (body === null) return refused > 0 ? err('not_listed') : ok(null);
  const sent = await post(
    'sentry_metrics',
    envelopeUrl(dsn),
    envelopeHeaders(dsn, client),
    body,
    'metrics_not_sent',
  );
  return sent.ok && refused > 0 ? err('not_listed') : sent;
}
