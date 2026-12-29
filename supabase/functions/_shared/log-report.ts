// A function's warnings and errors, sent to Sentry's logs a moment after they happen.
// makeLogger() does it, so every function has it. Without KV_SENTRY_DSN nothing is sent.
//
// A line is built again from FIELDS: a field that isn't there, or whose value has another
// shape than it says, stays behind in Supabase's own logs. So put a field here only when our
// code, or a service's list of error codes, writes its value. Never one that holds an ID of a
// member, a post or a message, or text that a person or another site wrote.
//
// Not sent, because it says nothing about our health and others decide how often it happens:
// a caller or a body that was refused, how a visitor's request ended, and how a member's
// ended, unless it failed on our side.
//
// A function that threw also becomes an error in Sentry, with the file and line (crash.ts).

import { crashEvent, KIND, makeCrashLimit, PLACE } from './crash.ts';
import type { LogLevel, Logger } from './log.ts';
import { makePost } from './post.ts';
import {
  environmentWord,
  envelope,
  envelopeHeaders,
  envelopeUrl,
  parseDsn,
  type Dsn,
} from './sentry.ts';

/** Lines are gathered this long, so that a run that warns 50 times sends once. */
const GATHER_MS = 1_000;
/** Different lines in one sending. The same line again only adds to its `times`. */
export const MAX_LINES = 50;

/**
 * One of our codes, with its step or the outbox's route: `network`, `block:timeout`,
 * `mail:http_403`, `notifications.deliver:timeout`.
 */
const CODE = /^([a-z]+[.-][a-z_]+:)?[A-Za-z]\w{0,39}(:[a-z]\w{0,39}){0,2}$/;
const NAME = /^[a-z]+([-_][a-z]+)*$/;

export const FIELDS: Readonly<Record<string, RegExp | 'number' | 'boolean'>> = {
  apple_error: CODE,
  bad_token: 'boolean',
  bucket: NAME,
  caller: NAME,
  channel: NAME,
  code: CODE,
  codes: CODE,
  count: 'number',
  days: 'number',
  event_type: /^[a-z_]+\.[a-z_]+$/,
  kind: KIND,
  left: 'number',
  list: NAME,
  place: PLACE,
  reason: CODE,
  refused: 'number',
  status: 'number',
  step: CODE,
  story: NAME,
};

type Value = string | number | boolean;

function sendable(name: string, value: unknown): Value | null {
  const kind = Object.hasOwn(FIELDS, name) ? FIELDS[name] : undefined;
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value) ? value : null;
  if (kind === 'boolean') return typeof value === 'boolean' ? value : null;
  if (!kind) return null;
  const words = Array.isArray(value) ? value : [value];
  const good = words.length > 0 && words.every((w) => typeof w === 'string' && kind.test(w));
  return good ? words.slice(0, 10).join(',') : null;
}

/** Others decide how often these happen. */
const QUIET = ['caller_refused', 'body_refused', 'apple_token_limited'];

/**
 * A member's request that failed on our side, and not because a rule said no. Not `timeout`:
 * for a link's preview that is only a slow website.
 */
const OURS = /^(unknown|network|provider_\w+)$/;

function worthSending(level: LogLevel, event: string, fields: Record<string, unknown>): boolean {
  if (level !== 'warn' && level !== 'error') return false;
  if (QUIET.includes(event)) return false;
  if (event !== 'handled') return true;
  if (fields.caller === 'visitor') return false;
  return fields.caller !== 'member' || OURS.test(String(fields.code));
}

interface Line {
  at: Date;
  level: 'warn' | 'error';
  event: string;
  fields: Record<string, Value>;
  times: number;
}

/** OpenTelemetry's numbers, which Sentry sorts by. */
const SEVERITY = { warn: 13, error: 17 };

const attribute = (value: Value) => ({
  value,
  type: typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'double') : typeof value,
});

/** In the shape that Sentry's own kit sends (@sentry/core, logs/envelope). */
export function logsEnvelope(
  fn: string,
  lines: readonly Line[],
  environment: string,
  now: Date,
): string {
  const trace_id = crypto.randomUUID().replaceAll('-', '');
  const items = lines.map(({ at, level, event, fields, times }) => ({
    timestamp: at.getTime() / 1000,
    trace_id,
    level,
    severity_number: SEVERITY[level],
    body: `${fn}: ${event}`,
    attributes: Object.fromEntries(
      Object.entries({
        'sentry.environment': environmentWord(environment),
        function: fn,
        event,
        times,
        ...fields,
      }).map(([name, value]) => [name, attribute(value)]),
    ),
  }));
  const item = {
    type: 'log',
    item_count: items.length,
    content_type: 'application/vnd.sentry.items.log+json',
  };
  return envelope({ sent_at: now.toISOString() }, item, { version: 2, items });
}

export interface ReportDeps {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  now: () => Date;
  /** Lets the work go on after the function has answered. */
  later: (work: Promise<void>) => void;
  gather: () => Promise<void>;
}

/** Supabase's runtime ends a function once it has answered, except for what it was told of. */
type Runtime = { EdgeRuntime?: { waitUntil(work: Promise<void>): void } };

const real: ReportDeps = {
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  now: () => new Date(),
  later: (work) => (globalThis as Runtime).EdgeRuntime?.waitUntil(work),
  gather: () => new Promise((resolve) => setTimeout(resolve, GATHER_MS)),
};

/** `log` writes only to Supabase's logs: a sending that fails must not cause another. */
export function makeLogReport(fn: string, log: Logger, deps: ReportDeps = real): Logger {
  let kept = new Map<string, Line>();
  let leftOut = 0;
  let crashes: string[] = [];
  const mayCrash = makeCrashLimit(fn);
  const environment = () => deps.env('KV_ENVIRONMENT')?.trim() ?? '';

  const send = async (dsn: Dsn) => {
    await deps.gather();
    const lines = [...kept.values()];
    if (leftOut > 0) log('warn', 'logs_left_out', { count: leftOut });
    const bodies = [logsEnvelope(fn, lines, environment(), deps.now()), ...crashes];
    kept = new Map();
    leftOut = 0;
    crashes = [];
    const post = makePost({ fetch: deps.fetch, log });
    const headers = envelopeHeaders(dsn, `nouzot-${fn}`);
    await Promise.all(
      bodies.map((body) => post('sentry_logs', envelopeUrl(dsn), headers, body, 'logs_not_sent')),
    );
  };

  return (level, event, fields = {}) => {
    // Whatever goes wrong here, the function's own work goes on.
    try {
      if (!worthSending(level, event, fields)) return;
      const dsn = parseDsn(deps.env('KV_SENTRY_DSN') ?? '');
      if (!dsn) return;
      const clean: Record<string, Value> = {};
      for (const [name, value] of Object.entries(fields)) {
        const safe = sendable(name, value);
        if (safe !== null) clean[name] = safe;
      }
      if (event === 'handler_threw') {
        const crash = crashEvent(fn, fields, environment(), deps.now());
        if (mayCrash(crash.key, deps.now())) crashes.push(crash.body);
      }
      const key = JSON.stringify([level, event, clean]);
      const same = kept.get(key);
      if (same) same.times += 1;
      else if (kept.size >= MAX_LINES) leftOut += 1;
      else {
        const first = kept.size === 0;
        const line = { at: deps.now(), level: level as Line['level'], event, fields: clean };
        kept.set(key, { ...line, times: 1 });
        if (first) deps.later(send(dsn).catch(() => log('error', 'logs_not_sent')));
      }
    } catch {
      log('error', 'logs_not_sent');
    }
  };
}
