// Where a function's time goes: one trace for a request, with a span for each call it made
// to the database or to another service, sent to Sentry after the function has answered.
// serve() does it, so every function has it. Without KV_SENTRY_DSN nothing is sent.
//
// A trace is built only from what this file writes: the function's name, a word for each
// call (requestName), times, and HTTP statuses. Never an address, a header, a body or an
// error's text, since any of them can hold a member's ID, a link or what someone wrote.

import { AsyncLocalStorage } from 'node:async_hooks';
import { realDeps, type ReportDeps } from './log-report.ts';
import { makeLogger } from './log.ts';
import { makePost } from './post.ts';
import { environmentWord, envelope, envelopeHeaders, envelopeUrl, parseDsn } from './sentry.ts';

/**
 * The part of a function's requests that is traced; 1 when left out. A trace has about six
 * spans, and Sentry allows only so many a month. Those that run each minute would be most of
 * them, and say the same each time. Anyone may call `health`.
 */
const RATES: Readonly<Record<string, number>> = {
  'dispatch-events': 0.1,
  'send-push': 0.1,
  health: 0,
};

/** Refused before any work was done. Others decide how often that happens. */
const REFUSED = [400, 401, 403, 405, 413, 429];

/** More calls than this in one request are only counted. */
export const MAX_SPANS = 100;

/** The services we call, by host. A page that a member linked to is `other site`. */
const SERVICES: readonly [RegExp, string][] = [
  [/^exp\.host$/, 'expo'],
  [/^api\.github\.com$/, 'github'],
  [/^api\.openai\.com$/, 'openai'],
  [/^appleid\.apple\.com$/, 'apple'],
  [/^ntfy\.sh$/, 'ntfy'],
  [/(^|\.)backblazeb2\.com$/, 'backblaze'],
];

/**
 * What our own project's address says, up to the first part that could name a thing. Only
 * our code sends a POST, so only there is a name that isn't on a list sure to be ours: a
 * link that a member posts, or a page that it leads to, can point here too.
 */
const OURS: readonly [RegExp, string, 'POST'?][] = [
  [/^\/rest\/v1\/rpc\/([a-z][a-z_]{0,62})$/, 'rpc', 'POST'],
  [/^\/functions\/v1\/([a-z][a-z-]{0,62})$/, 'function', 'POST'],
  [/^\/auth\/v1\/(admin|otp|signup|token|user|verify)(?:\/|$)/, 'auth'],
  [/^\/storage\/v1\/(object|bucket)(?:\/|$)/, 'storage'],
];

/** `rpc create_post`, `expo`, `other site`: our word for a call, never its address. */
export function requestName(url: string, method: string, supabaseUrl: string | undefined): string {
  if (!URL.canParse(url)) return 'other site';
  const { origin, hostname, pathname } = new URL(url);
  if (supabaseUrl && URL.canParse(supabaseUrl) && new URL(supabaseUrl).origin === origin) {
    for (const [path, kind, only] of OURS) {
      const name = path.exec(pathname)?.[1];
      if (name && (!only || only === method)) return `${kind} ${name}`;
    }
    return 'supabase';
  }
  return SERVICES.find(([host]) => host.test(hostname))?.[1] ?? 'other site';
}

interface Span {
  id: string;
  name: string;
  start: number;
  /** null while it goes on. */
  end: number | null;
  /** null: no answer came. */
  status: number | null;
}

interface Trace {
  id: string;
  spanId: string;
  spans: Span[];
  leftOut: number;
  /** The part of such requests that is traced, decided where the trace began. */
  rate: number;
  /** The function has answered: what it still does isn't part of the request. */
  over: boolean;
}

/** What a trace is passed on with. Both are Sentry's own names. */
const HEADER = 'sentry-trace';
const BAGGAGE = 'baggage';
const current = new AsyncLocalStorage<Trace>();

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** The trace a request belongs to, when the app or another function started one. */
export function parentOf(
  headers: Headers,
): { id: string; spanId: string; sampled: boolean; rate: number } | null {
  const [, id, spanId, flag] =
    /^([0-9a-f]{32})-([0-9a-f]{16})-([01])$/.exec(headers.get(HEADER) ?? '') ?? [];
  if (!id || !spanId) return null;
  // Sentry counts one request at 0.1 as ten, so a caller can't name a rate that we never use.
  const [, given] =
    /(?:^|,)\s*sentry-sample_rate=(0?\.\d{1,6}|1)(?:,|$)/.exec(headers.get(BAGGAGE) ?? '') ?? [];
  return { id, spanId, sampled: flag === '1', rate: Number(given) >= 0.01 ? Number(given) : 1 };
}

/** Sentry's words for how a span ended. */
function statusWord(status: number | null): string {
  if (status === null) return 'unavailable';
  if (status < 400) return 'ok';
  return status < 500 ? 'invalid_argument' : 'internal_error';
}

export type TraceDeps = Pick<ReportDeps, 'env' | 'fetch' | 'now' | 'later'> & {
  random: () => number;
};

const real: TraceDeps = { ...realDeps, random: Math.random };

const seconds = (ms: number) => ms / 1000;

/** One Sentry transaction, in the shape its own kit sends. */
function transaction(
  fn: string,
  publicKey: string,
  trace: Trace,
  parentSpanId: string | undefined,
  request: { start: number; end: number; status: number },
  environment: string,
): string {
  const event_id = hex(16);
  return envelope(
    {
      event_id,
      sent_at: new Date(request.end).toISOString(),
      // Lets Sentry work out how many requests there really were.
      trace: {
        trace_id: trace.id,
        public_key: publicKey,
        sample_rate: String(trace.rate),
        sampled: 'true',
      },
    },
    { type: 'transaction' },
    {
      event_id,
      type: 'transaction',
      platform: 'javascript',
      transaction: fn,
      transaction_info: { source: 'custom' },
      environment: environmentWord(environment),
      start_timestamp: seconds(request.start),
      timestamp: seconds(request.end),
      tags: { function: fn },
      contexts: {
        trace: {
          trace_id: trace.id,
          span_id: trace.spanId,
          ...(parentSpanId ? { parent_span_id: parentSpanId } : {}),
          op: 'function.server',
          status: statusWord(request.status),
          data: {
            'http.response.status_code': request.status,
            'sentry.sample_rate': trace.rate,
            ...(trace.leftOut > 0 ? { calls_left_out: trace.leftOut } : {}),
          },
        },
      },
      spans: trace.spans.map(({ id, name, start, end, status }) => ({
        trace_id: trace.id,
        span_id: id,
        parent_span_id: trace.spanId,
        op: 'http.client',
        description: name,
        start_timestamp: seconds(start),
        timestamp: seconds(end ?? request.end),
        // Still going on when the function answered: it stopped waiting for this one.
        status: end === null ? 'cancelled' : statusWord(status),
        data: status === null ? {} : { 'http.response.status_code': status },
      })),
    },
  );
}

/** Answers with `run`, and tells Sentry how long it and its calls took. Never changes the answer. */
export async function traced(
  fn: string,
  req: Request,
  run: () => Promise<Response>,
  deps: TraceDeps = real,
): Promise<Response> {
  const dsn = parseDsn(deps.env('KV_SENTRY_DSN') ?? '');
  const rate = RATES[fn] ?? 1;
  const parent = parentOf(req.headers);
  const wanted = rate > 0 && (parent ? parent.sampled : deps.random() < rate);
  if (!dsn || !wanted || req.method === 'OPTIONS') return run();

  const trace: Trace = {
    id: parent?.id ?? hex(16),
    spanId: hex(8),
    spans: [],
    leftOut: 0,
    rate: parent?.rate ?? rate,
    over: false,
  };
  const start = deps.now().getTime();
  const res = await current.run(trace, run);
  trace.over = true;
  if (REFUSED.includes(res.status)) return res;

  // This one writes only to Supabase's logs: a sending that fails must not cause another.
  const log = makeLogger(fn, console.log);
  try {
    const body = transaction(
      fn,
      dsn.publicKey,
      trace,
      parent?.spanId,
      { start, end: deps.now().getTime(), status: res.status },
      deps.env('KV_ENVIRONMENT')?.trim() ?? '',
    );
    const headers = envelopeHeaders(dsn, `nouzot-${fn}`);
    const post = makePost({ fetch: deps.fetch, log });
    const sent = post('sentry_trace', envelopeUrl(dsn), headers, body, 'trace_not_sent');
    deps.later(sent.then(() => {}));
  } catch {
    log('error', 'trace_not_sent');
  }
  return res;
}

/** fetch that writes down each call of the request it is made for. */
export function tracedFetch(base: typeof fetch, deps: Pick<TraceDeps, 'env' | 'now'> = real) {
  const call: typeof fetch = async (input, init) => {
    const trace = current.getStore();
    if (!trace || trace.over) return await base(input, init);
    const url = input instanceof Request ? input.url : String(input);
    // What we send to Sentry is not the function's own work.
    const sentry = parseDsn(deps.env('KV_SENTRY_DSN') ?? '')?.origin;
    if (sentry && url.startsWith(`${sentry}/`)) return await base(input, init);

    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const name = requestName(url, method.toUpperCase(), deps.env('SUPABASE_URL'));
    const start = deps.now().getTime();
    const span: Span = { id: hex(8), name, start, end: null, status: null };
    if (trace.spans.length < MAX_SPANS) trace.spans.push(span);
    else trace.leftOut += 1;
    const ended = (status: number | null) => {
      if (trace.over) return;
      span.end = deps.now().getTime();
      span.status = status;
    };
    let options = init;
    if (name.startsWith('function ')) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
      headers.set(HEADER, `${trace.id}-${span.id}-1`);
      headers.set(BAGGAGE, `sentry-sample_rate=${trace.rate}`);
      options = { ...init, headers };
    }
    try {
      const res = await base(input, options);
      ended(res.status);
      return res;
    } catch (e) {
      ended(null);
      throw e;
    }
  };
  return call;
}

/** From here on, every fetch in this worker goes through tracedFetch. Called once, by serve(). */
export function traceFetches(): void {
  try {
    globalThis.fetch = tracedFetch(globalThis.fetch);
  } catch {
    // A trace without its calls is better than a function that doesn't start.
  }
}
