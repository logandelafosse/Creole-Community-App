import { scrubError, scrubText, type ReportProvider, type SafeContext } from '@kv/kernel';
import * as Sentry from '@sentry/react-native';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import type { Try } from './stories';
import { traceOptions } from './traces';

// Sentry, the error-reporting provider. Loaded only by reporting.ts, and only in
// a phone build that has a DSN.

// Facts about the phone and the app version. Nothing the member wrote or opened.
const CONTEXTS = ['app', 'device', 'os', 'react_native_context', 'runtime'];
const TAGS: (keyof SafeContext)[] = ['route', 'module', 'code'];

/** Scrubbed text; anything that isn't text is left out. */
const clean = (value: unknown) => (typeof value === 'string' ? scrubText(value) : undefined);

/**
 * What leaves the app: the scrubbed error, its stack, our three tags, and facts
 * about the phone and version. Everything else the SDK gathers (addresses that
 * were opened, breadcrumbs, extra data) is left out. The user is only the random
 * id of this install, which counts how many phones an error reaches.
 * Crashes of native code don't pass here: the native SDKs send those themselves.
 */
export function safeEvent(
  event: Sentry.ErrorEvent,
  hint?: { originalException?: unknown },
): Sentry.ErrorEvent {
  // What the SDK caught by itself can be a thrown value that isn't an Error, which
  // may be the member's own text: only its type is sent, as kernel.report does.
  const thrown = hint?.originalException;
  const unsafe =
    hint && 'originalException' in hint && !(thrown instanceof Error) ? scrubError(thrown) : null;
  const { contexts, exception, tags, user } = event;
  const { name: _name, ...device } = contexts?.device ?? {};
  return {
    type: event.type,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    dist: event.dist,
    environment: event.environment,
    sdk: event.sdk,
    debug_meta: event.debug_meta,
    message: unsafe ? undefined : clean(event.message),
    exception: exception && {
      // After the first come the error's causes; one without a stack was not an Error.
      values: exception.values?.map((e, i) => ({
        type: unsafe ? unsafe.name : clean(e.type),
        value: unsafe ? unsafe.message : i > 0 && !e.stacktrace ? undefined : clean(e.value),
        mechanism: e.mechanism && { type: e.mechanism.type, handled: e.mechanism.handled },
        stacktrace: e.stacktrace,
      })),
    },
    contexts: Object.fromEntries(
      Object.entries({ ...contexts, device }).filter(([key]) => CONTEXTS.includes(key)),
    ),
    tags: Object.fromEntries(TAGS.flatMap((key) => (tags?.[key] ? [[key, tags[key]]] : []))),
    user: user?.id === undefined ? undefined : { id: user.id },
  };
}

/** An event that can't be made safe is not sent: when beforeSend throws, Sentry sends its own. */
function safeOrNothing(...args: Parameters<typeof safeEvent>): Sentry.ErrorEvent | null {
  try {
    return safeEvent(...args);
  } catch {
    return null;
  }
}

/** The only numbers the app sends, and the only words that go with one. The server's list is METRICS. */
const NUMBERS = ['story', 'story.time'];
const WORDS = ['story', 'outcome', 'code', 'source', 'system', 'version', 'sentry.environment'];

/** Sentry adds this install's random id and more to each number: only our own words stay. */
export function safeMetric(metric: Sentry.Metric): Sentry.Metric | null {
  if (!NUMBERS.includes(metric.name)) return null;
  const { name, type, unit, value, attributes = {} } = metric;
  return {
    name,
    type,
    unit,
    value,
    attributes: Object.fromEntries(
      WORDS.flatMap((key) => (attributes[key] === undefined ? [] : [[key, attributes[key]]])),
    ),
  };
}

/** One try of a story: a count, and how long it took when it worked. */
export function countStory({ story, outcome, code, ms }: Try): void {
  // Sentry knows the version of a crash from the phone's own system, but not of a number.
  const version = Constants.expoConfig?.version ?? 'unknown';
  const words = { story, source: 'member', system: Platform.OS, version };
  // A scope of its own, or every number from one use of the app would carry the same trace id.
  const scope = new Sentry.Scope();
  Sentry.metrics.count('story', 1, { attributes: { ...words, outcome, code }, scope });
  if (outcome !== 'worked') return;
  Sentry.metrics.distribution('story.time', ms, { attributes: words, unit: 'millisecond', scope });
}

export function sentryOptions(dsn: string, environment: string): Sentry.ReactNativeOptions {
  return {
    dsn,
    environment,
    sendDefaultPii: false,
    beforeSend: safeOrNothing,
    beforeSendMetric: safeMetric,
    // Breadcrumbs hold request addresses and console text. The number also turns
    // them off in the native SDKs, whose crash reports don't pass beforeSend.
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableCaptureFailedRequests: false,
    // Crash-free sessions per version: one start and end per use of the app.
    enableAutoSessionTracking: true,
    ...traceOptions(environment),
  };
}

/** Starts Sentry, which from here on also catches crashes and unhandled errors. */
export function startSentry(dsn: string, environment: string): ReportProvider {
  Sentry.init(sentryOptions(dsn, environment));
  return {
    // The version and environment are left to Sentry, which sets them on native crashes too.
    capture(error, context) {
      const e = new Error(error.message);
      e.name = error.name;
      e.stack = error.stack;
      Sentry.captureException(e, { tags: { ...context } });
    },
  };
}
