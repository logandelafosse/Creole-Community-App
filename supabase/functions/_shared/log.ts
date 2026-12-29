// Structured logs: one JSON object per line, so the Supabase log explorer can
// filter by `fn`, `event`, and `level`. Fields whose names look like secrets are
// replaced before they are written. Never log message text or other content.
// Warnings and errors also go to Sentry, with fewer fields (log-report.ts).

import { makeLogReport } from './log-report.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type Logger = (level: LogLevel, event: string, fields?: Record<string, unknown>) => void;

const SECRET_NAME = /secret|token|key|authorization|password|cookie/i;

export function redact(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(fields)) {
    out[name] = SECRET_NAME.test(name) ? '[redacted]' : value;
  }
  return out;
}

/** `sink` is for tests; with one, nothing goes to Sentry. */
export function makeLogger(
  fn: string,
  sink?: (line: string) => void,
  now: () => Date = () => new Date(),
): Logger {
  const write = sink ?? console.log;
  const log: Logger = (level, event, fields = {}) => {
    write(JSON.stringify({ at: now().toISOString(), level, fn, event, ...redact(fields) }));
  };
  if (sink) return log;
  const report = makeLogReport(fn, log);
  return (level, event, fields) => {
    log(level, event, fields);
    report(level, event, fields);
  };
}
