import { inExpoGo } from '@kv/kernel/native';
import * as Sentry from '@sentry/react-native';
import { AppState, Platform } from 'react-native';

// Where the time goes when someone opens a screen: one trace for each opening, with the app's
// start and every request the screen made. Sentry's own kit measures. What leaves the phone is
// built again here, from our own words and numbers only. Never who, which phone, an address, or
// anything someone wrote, opened or looked for.

/** Traces of one use of the app, so that a screen that keeps reloading can't fill Sentry. */
export const MAX_TRACES = 100;
const MAX_SPANS = 60;

/** Everything on the dev version, which few people have. Else one in ten. */
export const rateFor = (environment: string) => (environment === 'dev' ? 1 : 0.1);

/**
 * What our own server's address says, up to the first part that could name a thing. The same
 * list as the server functions' (supabase/functions/_shared/trace.ts), and views. Only our code
 * sends a POST, so only there is a name that isn't on a list sure to be ours.
 */
const OURS: readonly [RegExp, string, 'POST'?][] = [
  [/^\/rest\/v1\/rpc\/([a-z][a-z_]{0,62})$/, 'rpc', 'POST'],
  [/^\/functions\/v1\/([a-z][a-z-]{0,62})$/, 'function', 'POST'],
  [/^\/auth\/v1\/(logout|otp|signup|token|user|verify)(?:\/|$)/, 'auth'],
  [/^\/storage\/v1\/(object|bucket)(?:\/|$)/, 'storage'],
];

const base = () => process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');

/** `rpc get_timeline`, `storage object`, `other site`: our word for a request, never its address. */
export function requestName(address: string, method: string, server = base()): string {
  if (!server || !address.startsWith(`${server}/`)) return 'other site';
  const path = address.slice(server.length).split(/[?#]/)[0] ?? '';
  for (const [pattern, kind, only] of OURS) {
    const name = pattern.exec(path)?.[1];
    if (name && (!only || only === method)) return `${kind} ${name}`;
  }
  return path.startsWith('/rest/v1/') ? 'view' : 'server';
}

/**
 * A screen's pattern, such as `/post/[id]`, from Expo Router's segments, such as
 * `(app)/post/[id]`. A name that isn't a pattern of ours is `other`.
 */
export function screenName(names: unknown): string {
  if (typeof names !== 'string') return 'other';
  const parts = names.split('/').filter((part) => part && !/^\(.*\)$/.test(part));
  const ours = parts.every((part) => /^([a-z]+(-[a-z]+)*|\[[a-z]+\])$/.test(part));
  return ours && parts.length <= 6 ? `/${parts.join('/')}` : 'other';
}

/** What Sentry's kit measures besides requests, under its own names. */
const STEPS: Readonly<Record<string, string>> = {
  'app.start.cold': 'app start',
  'app.start.warm': 'app start',
};
const MEASURES = [
  'app_start_cold',
  'app_start_warm',
  'frames_total',
  'frames_slow',
  'frames_frozen',
];
/** Sentry's words for how a span ended. */
const ENDS = [
  'ok',
  'cancelled',
  'deadline_exceeded',
  'internal_error',
  'invalid_argument',
  'not_found',
  'permission_denied',
  'resource_exhausted',
  'unauthenticated',
  'unavailable',
  'unknown_error',
];
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

type Transaction = Parameters<NonNullable<Sentry.ReactNativeOptions['beforeSendTransaction']>>[0];
type Span = NonNullable<Transaction['spans']>[number];

const endOf = (status: unknown) => ENDS.find((word) => word === status);
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A span in our own words, or null for one we have no word for. */
function safeSpan({ span_id, start_timestamp, timestamp, op, status, data }: Span) {
  const times = { span_id, start_timestamp, timestamp, status: endOf(status) };
  if (op === 'http.client') {
    const method = METHODS.find((word) => word === data['http.method']) ?? 'GET';
    const code = data['http.response.status_code'];
    return {
      ...times,
      op,
      description: requestName(String(data['http.url'] ?? data.url ?? ''), method),
      data: {
        'http.method': method,
        ...(isNumber(code) ? { 'http.response.status_code': code } : {}),
      },
    };
  }
  const description = op && Object.hasOwn(STEPS, op) ? STEPS[op] : undefined;
  return description ? { ...times, op, description, data: {} } : null;
}

/** What leaves the phone of one screen's opening. null: nothing. */
export function safeTransaction(event: Transaction): Transaction | null {
  const trace = event.contexts?.trace;
  // The kit calls one `ui.load` once it has put the app's start in it.
  if (!trace || (trace.op !== 'navigation' && trace.op !== 'ui.load')) return null;
  const { trace_id, span_id, op, status } = trace;
  const spans = (event.spans ?? [])
    // Each part of the start has the same `op` as the whole, which alone is right under the root.
    .filter((span) => !span.op?.startsWith('app.start') || span.parent_span_id === span_id)
    .flatMap((span) => safeSpan(span) ?? [])
    .slice(0, MAX_SPANS);
  // A screen that waited for nothing has no time to show, unless it is the first.
  if (!spans.length && op !== 'ui.load') return null;
  const system = event.contexts?.os?.name;
  const rate = trace.data?.['sentry.sample_rate'];
  return {
    type: 'transaction',
    event_id: event.event_id,
    platform: event.platform,
    release: event.release,
    dist: event.dist,
    environment: event.environment,
    sdk: event.sdk && {
      name: event.sdk.name,
      version: event.sdk.version,
    },
    transaction: screenName(event.transaction),
    transaction_info: { source: 'route' },
    start_timestamp: event.start_timestamp,
    timestamp: event.timestamp,
    contexts: {
      trace: {
        trace_id,
        span_id,
        op,
        status: endOf(status),
        // Lets Sentry work out how many openings there really were.
        data: isNumber(rate) ? { 'sentry.sample_rate': rate } : {},
      },
      ...(system === 'Android' || system === 'iOS' ? { os: { name: system } } : {}),
    },
    measurements: Object.fromEntries(
      MEASURES.flatMap((name) => {
        const measure = event.measurements?.[name];
        if (!isNumber(measure?.value)) return [];
        const unit = name.startsWith('frames') ? 'none' : 'millisecond';
        return [[name, { value: measure.value, unit }]];
      }),
    ),
    // All under the screen: a span between them may be one that was left out.
    spans: spans.map((span) => ({ ...span, trace_id, parent_span_id: span_id })) as Span[],
  };
}

/** The trace of the app's start, until its first screen has it; its ID; and whether it was shown. */
let start: ReturnType<typeof Sentry.startIdleNavigationSpan>;
let wait: ReturnType<typeof Sentry.startInactiveSpan> | undefined;
let startId: string | undefined;
let shown = false;

/** At most MAX_TRACES for one use of the app. A trace that can't be made safe is not sent. */
function makeLimit() {
  let sent = 0;
  return (event: Transaction): Transaction | null => {
    try {
      const trace = event.contexts?.trace;
      // A start without a screen is no screen's. And the kit puts the app's start in the first
      // trace that is sent, whichever screen that is.
      const wrong = trace?.span_id === startId ? !shown : trace?.op === 'ui.load';
      const safe = sent < MAX_TRACES && !wrong ? safeTransaction(event) : null;
      if (safe) sent += 1;
      return safe;
    } catch {
      return null;
    }
  };
}

/** Turns tracing on, for sentryOptions. */
export function traceOptions(environment: string): Partial<Sentry.ReactNativeOptions> {
  // Expo Go has none of the kit's native code.
  const native = !inExpoGo();
  const server = base();
  return {
    tracesSampleRate: rateFor(environment),
    beforeSendTransaction: makeLimit(),
    // It reads parts of Expo Router that ours no longer has.
    integrations: (all) => all.filter(({ name }) => name !== 'ExpoRouter'),
    // Which trace a request belongs to is told to our own functions only.
    // Not a pattern, which the kit's native code can't read.
    tracePropagationTargets: server ? [`${server}/functions/v1/`] : [],
    enableNativeFramesTracking: native,
    enableAppStartTracking: native,
    // Looks at the clock 20 times a second while a trace runs.
    enableStallTracking: false,
    enableUserInteractionTracing: false,
  };
}

/** Starts the first trace before anything is asked for or drawn. The first screen goes on with it. */
export function traceStart(): void {
  start = wait = startId = undefined;
  shown = false;
  // The kit times nothing now, nor would it for a screen that goes on with this trace. An iPhone
  // is always `inactive` here, so there the first trace starts with the first screen.
  const state = AppState.currentState;
  if (state === 'background' || (Platform.OS === 'ios' && state === 'inactive')) return;
  start = Sentry.startIdleNavigationSpan({ name: '/' });
  startId = start?.spanContext().spanId;
  // A trace in which nothing runs ends after a second, and fonts can take longer.
  wait = Sentry.startInactiveSpan({ name: 'first screen', op: 'wait' });
}

/**
 * Starts the trace of a screen that has just opened (ScreenTimer.tsx). It ends by itself, a second
 * after the last request. The kit's own ways to hear of a screen need an event that Expo Router no
 * longer sends.
 */
export function traceScreen(segments: string): void {
  const name = screenName(segments);
  const first = start;
  start = undefined;
  if (!shown) {
    shown = true;
    // The start ends here. Without this, the kit takes the moment our code began to run.
    if (!inExpoGo()) Sentry.appLoaded();
    wait?.end();
    if (first && Sentry.spanToJSON(first).timestamp === undefined) {
      first.updateName(name);
      return;
    }
  }
  const span = Sentry.startIdleNavigationSpan({ name });
  startId ??= span?.spanContext().spanId;
}
