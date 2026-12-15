// Structured logs: one JSON object per line, so the Supabase log explorer can
// filter by `fn`, `event`, and `level`. Fields whose names look like secrets are
// replaced before they are written. Never log message text or other content.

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

export function makeLogger(
  fn: string,
  sink: (line: string) => void = console.log,
  now: () => Date = () => new Date(),
): Logger {
  return (level, event, fields = {}) => {
    sink(JSON.stringify({ at: now().toISOString(), level, fn, event, ...redact(fields) }));
  };
}
