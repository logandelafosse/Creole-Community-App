import { scrubText, type ReportProvider, type SafeContext } from '@kv/kernel';
import * as Sentry from '@sentry/react-native';

// Sentry, the error-reporting provider. Loaded only by reporting.ts, and only in
// a phone build that has a DSN.

// Facts about the phone and the app version. Nothing the member wrote or opened.
const CONTEXTS = ['app', 'device', 'os', 'react_native_context', 'runtime'];
const TAGS: (keyof SafeContext)[] = ['route', 'module', 'code'];

/**
 * What leaves the app: the scrubbed error, its stack, our three tags, and facts
 * about the phone and version. Everything else the SDK gathers (addresses that
 * were opened, breadcrumbs, extra data) is left out. The user is only the random
 * id of this install, which counts how many phones an error reaches.
 */
export function safeEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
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
    message: event.message === undefined ? undefined : scrubText(event.message),
    exception: exception && {
      values: exception.values?.map((e) => ({
        type: e.type,
        value: e.value === undefined ? undefined : scrubText(e.value),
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

export function sentryOptions(dsn: string, environment: string): Sentry.ReactNativeOptions {
  return {
    dsn,
    environment,
    sendDefaultPii: false,
    beforeSend: safeEvent,
    // Breadcrumbs hold request addresses and console text. The number also turns
    // them off in the native SDKs, whose crash reports don't pass beforeSend.
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableCaptureFailedRequests: false,
    // Crash-free sessions per version: one start and end per use of the app.
    enableAutoSessionTracking: true,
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
