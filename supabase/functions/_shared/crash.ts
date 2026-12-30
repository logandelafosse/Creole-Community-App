// A function that threw: where in our code, for the log and for Sentry's errors.
//
// The message of an error can hold what someone wrote or whose it was, so it stays in
// Supabase's own logs. What leaves is the kind of error and the places in our files, each
// checked against a pattern.

import { environmentWord, envelope } from './sentry.ts';

/** `TypeError`. */
export const KIND = /^[A-Z]\w{0,59}$/;
/** `robot-check/handler.ts:120`. */
export const PLACE = /^[a-z_-]+\/[a-z_-]+\.ts:\d{1,6}$/;
/** Then the function's name, such as `tell`, `async Object.post` or `new Thing`. */
const FRAME =
  /^([a-z_-]+\/[a-z_-]+\.ts):(\d{1,6}):(\d{1,6})(?: ((?:async |new )*[\w.$<>]{1,60}(?: \[as [\w.$<>]{1,60}\])?))?$/;
const MAX_FRAMES = 20;

/**
 * The places of an error's stack in our own files, innermost first, as
 * `robot-check/handler.ts:120:5 tell`. The stack starts with the message, which is cut off:
 * what we can't tell from it is left out whole.
 */
function places(error: Error): string[] {
  const { stack = '', message } = error;
  const from = stack.indexOf(message);
  if (from < 0 || !/^\w{0,60}(: )?$/.test(stack.slice(0, from))) return [];
  return stack
    .slice(from + message.length)
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const [, name = '', file, row, column] =
        /^ +at (?:async )?(?:(.+) \()?file:\/\/\S*?([a-z_-]+\/[a-z_-]+\.ts):(\d+):(\d+)\)?$/.exec(
          line,
        ) ?? [];
      const place = `${file}:${row}:${column}${name ? ` ${name}` : ''}`;
      // Every call passes through trace.ts, so it says nothing about where one failed.
      return file && file !== '_shared/trace.ts' && FRAME.test(place) ? [place] : [];
    })
    .slice(0, MAX_FRAMES);
}

/** For `log('error', 'handler_threw', …)`. */
export function crashFields(e: unknown): Record<string, unknown> {
  if (!(e instanceof Error)) return { error: String(e), kind: 'Thrown', stack: [] };
  const stack = places(e);
  return {
    error: e.message,
    kind: e.name,
    place: /^[^:]+:\d+/.exec(stack[0] ?? '')?.[0],
    stack,
  };
}

/**
 * Functions called so often that one that always throws would use up a month's errors (5,000)
 * in days. They send only in the first minutes of an hour: for a job, as many as lie between
 * two runs, so one run an hour. Anyone may call `health`, and Sentry's own check of it tells
 * when it doesn't answer. The line in the log goes every time.
 */
const OFTEN: Readonly<Record<string, number>> = {
  'dispatch-events': 1,
  'send-push': 1,
  'health-watch': 5,
  health: 1,
};
const HOUR = 3_600_000;
/** Kept by the worker, since a function makes its log anew for each request. */
const lastSent = new Map<string, number>();

/** Whether this error may be sent now: the same one not twice an hour from one worker. */
export function mayTell(fn: string, key: string, now: Date, last = lastSent): boolean {
  if (now.getUTCMinutes() >= (OFTEN[fn] ?? 60)) return false;
  const before = last.get(key);
  if (before !== undefined && now.getTime() - before < HOUR) return false;
  last.set(key, now.getTime());
  return true;
}

/** What `handler_threw` said, as one Sentry error, and its key. One kind at one place is one problem. */
export function crashEvent(
  fn: string,
  fields: Readonly<Record<string, unknown>>,
  environment: string,
  now: Date,
): { key: string; body: string } {
  const kind = KIND.test(String(fields.kind)) ? String(fields.kind) : 'Error';
  const stack = Array.isArray(fields.stack) ? fields.stack : [];
  const frames = stack.flatMap((line: unknown) => {
    const [, filename, lineno, colno, name] = FRAME.exec(String(line)) ?? [];
    if (!filename) return [];
    return [
      {
        filename,
        lineno: Number(lineno),
        colno: Number(colno),
        ...(name ? { function: name } : {}),
        in_app: true,
      },
    ];
  });
  // Not the line: it moves with every change above it.
  const at = frames[0] ? [frames[0].filename, frames[0].function ?? ''] : [];
  const fingerprint = [fn, kind, ...at];
  const event_id = crypto.randomUUID().replaceAll('-', '');
  const event = {
    event_id,
    timestamp: now.getTime() / 1000,
    platform: 'javascript',
    level: 'error',
    logger: fn,
    transaction: fn,
    environment: environmentWord(environment),
    tags: { function: fn },
    fingerprint,
    exception: {
      values: [
        {
          type: kind,
          value: `${fn} threw. The message is in Supabase's logs of this function.`,
          mechanism: { type: 'generic', handled: false },
          // Sentry wants the innermost last.
          ...(frames.length > 0 ? { stacktrace: { frames: frames.reverse() } } : {}),
        },
      ],
    },
  };
  return {
    key: fingerprint.join(' '),
    body: envelope({ event_id, sent_at: now.toISOString() }, { type: 'event' }, event),
  };
}
