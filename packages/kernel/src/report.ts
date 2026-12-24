// kernel.report: send an error to the error-reporting provider without
// private content. The provider is plugged in once, by the app
// (apps/mobile/src/reporting.ts). Until then, and in tests, nothing is sent.

/** What a caller may attach. Anything else is dropped before sending. */
export type ReportContext = {
  /** Screen route, such as "/post/[id]". Use the pattern, not the filled-in URL. */
  route?: string;
  /** Module that failed, such as "content". */
  module?: string;
  /** Result code, such as "rate_limited". */
  code?: string;
  /** Any other keys are dropped. */
  [key: string]: unknown;
};

export type SafeContext = { route?: string; module?: string; code?: string };

export type ReportedError = { name: string; message: string; stack?: string };

export type ReportTags = { release: string; environment: string };

export interface ReportProvider {
  capture(error: ReportedError, context: SafeContext, tags: ReportTags): void;
}

type State = { provider: ReportProvider | null; tags: ReportTags; enabled: boolean };

const state: State = {
  provider: null,
  tags: { release: 'unknown', environment: 'unknown' },
  enabled: false,
};

const ALLOWED: (keyof SafeContext)[] = ['route', 'module', 'code'];
const MAX_FIELD = 120;

const PATTERNS: [RegExp, string][] = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'], // JWT
  [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [token]'],
  [/\b(sb_(?:secret|publishable)_|sk-)[\w-]+/g, '[key]'],
  // Account, post and conversation ids are UUIDs. The one in an iOS stack trace is the
  // app's own folder, and stays: Sentry reads the file names around it.
  [/(?<!\/Application\/)\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '[id]'],
  [/([?&](?:token|access_token|refresh_token|code|key)=)[^&\s]+/gi, '$1[token]'],
];

/** Removes email addresses, tokens, keys and ids from free text. */
export function scrubText(text: string): string {
  return PATTERNS.reduce((out, [re, sub]) => out.replace(re, sub), text);
}

/** Keeps only route, module and code, as short scrubbed strings. */
export function scrubContext(context: ReportContext | undefined): SafeContext {
  const safe: SafeContext = {};
  if (!context) return safe;
  for (const key of ALLOWED) {
    const value = context[key];
    if (typeof value === 'string' && value.length > 0) {
      safe[key] = scrubText(value).slice(0, MAX_FIELD);
    }
  }
  return safe;
}

export function scrubError(error: unknown): ReportedError {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: scrubText(error.message),
      ...(error.stack ? { stack: scrubText(error.stack) } : {}),
    };
  }
  // A thrown non-Error may be user content; keep only its type.
  return { name: 'NonError', message: `Thrown value of type ${typeof error}` };
}

/** Called once by the app at start-up. */
export function configureReporting(options: {
  provider: ReportProvider | null;
  release: string;
  environment: string;
  enabled: boolean;
}): void {
  state.provider = options.provider;
  state.tags = { release: options.release, environment: options.environment };
  state.enabled = options.enabled && !isTestRun();
}

export function isReportingEnabled(): boolean {
  return state.enabled && state.provider !== null;
}

/** Reports an error with route, module and Result code only. Never throws. */
export function report(error: unknown, context?: ReportContext): void {
  if (!isReportingEnabled() || !state.provider) return;
  try {
    state.provider.capture(scrubError(error), scrubContext(context), state.tags);
  } catch {
    // Reporting must never break the app.
  }
}

function isTestRun(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return Boolean(env?.JEST_WORKER_ID);
}
