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

const METRICS = {
  /** Events of one goal that met it, and all of them, for one day (api.take_sli_days). */
  'goal.good': { type: 'counter', words: { goal: GOALS } },
  'goal.total': { type: 'counter', words: { goal: GOALS } },
  /** Health checks failing at this run of health-watch. */
  'health.failing': { type: 'gauge', words: {} },
} as const;

/** What KV_ENVIRONMENT may be; anything else goes as unknown. */
const ENVIRONMENTS = ['dev', 'prod'];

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
    value,
    attributes: {
      'sentry.environment': text(ENVIRONMENTS.includes(environment) ? environment : 'unknown'),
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
