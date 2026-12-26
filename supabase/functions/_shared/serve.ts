// The one way a function handles a request:
//   1. POST only, unless spec.methods says otherwise.
//   2. Caller check against spec.callers (before anything else runs).
//   3. Read the JSON body, up to spec.maxBodyBytes (body.ts), and parse it with spec.parse.
//   4. spec.handle(input, adapter, caller) returns a Result.
// A function holds no rules: the handler shapes input and output, and may end
// by calling one RPC through its adapter. Rules live in the database.

import { MAX_BODY_BYTES, readBody } from './body.ts';
import { checkCaller, type Caller, type CallerDeps, type CallerKind } from './caller.ts';
import { corsFor, preflight, webOrigins } from './cors.ts';
import type { Logger } from './log.ts';
import type { Result } from './result.ts';

export interface FunctionSpec<I, O, A> {
  /** Must equal the function's directory name. */
  name: string;
  /** Who may call. Never empty; a shared test checks every function. */
  callers: readonly CallerKind[];
  /** Whether the web app calls it, so browsers on its origins may (cors.ts). Off when left out. */
  web?: boolean;
  /** Methods it answers; POST only when left out. A GET or HEAD has no body to parse. */
  methods?: readonly ('GET' | 'HEAD' | 'POST')[];
  parse(body: unknown): Result<I>;
  handle(input: I, adapter: A, caller: Caller): Promise<Result<O>>;
  /** The longest body it reads; MAX_BODY_BYTES when left out. */
  maxBodyBytes?: number;
}

export interface ServeDeps<A> {
  callers: CallerDeps;
  adapter: A;
  log: Logger;
}

const STATUS: Record<string, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  invalid: 400,
  body_too_large: 413,
  rate_limited: 429,
  unknown: 500,
  network: 502,
  timeout: 504,
  watch_late: 503,
};

/** HTTP status for a Result code. Domain codes (from an RPC's kv:<code>) are 422. */
export function statusFor(code: string): number {
  return STATUS[code] ?? 422;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const fail = (code: string) => json(statusFor(code), { ok: false, code });

const methodsOf = (spec: { methods?: readonly string[] }) => spec.methods ?? ['POST'];

export async function respond<I, O, A>(
  req: Request,
  spec: FunctionSpec<I, O, A>,
  deps: ServeDeps<A>,
): Promise<Response> {
  if (!methodsOf(spec).includes(req.method)) return fail('method_not_allowed');

  const caller = await checkCaller(req.headers, spec.callers, deps.callers);
  if (!caller.ok) {
    deps.log('warn', 'caller_refused', { code: caller.code });
    return fail(caller.code);
  }

  const text = await readBody(req, spec.maxBodyBytes ?? MAX_BODY_BYTES);
  if (!text.ok) {
    deps.log('warn', 'body_refused', { code: text.code });
    return fail(text.code);
  }
  let body: unknown = null;
  if (text.value.length > 0) {
    try {
      body = JSON.parse(text.value);
    } catch {
      return fail('invalid');
    }
  }
  const input = spec.parse(body);
  if (!input.ok) return fail(input.code);

  try {
    const result = await spec.handle(input.value, deps.adapter, caller.value);
    deps.log(result.ok ? 'info' : 'warn', 'handled', {
      caller: caller.value.kind,
      code: result.ok ? 'ok' : result.code,
    });
    return result.ok ? json(200, result) : fail(result.code);
  } catch (e) {
    deps.log('error', 'handler_threw', { error: e instanceof Error ? e.message : String(e) });
    return fail('unknown');
  }
}

/**
 * One request, with what a browser needs around `respond` where the web app calls the
 * function: OPTIONS is answered before anything is made, and every answer, refusals
 * included, names the caller's origin when `origins` (KV_WEB_ORIGINS) lists it.
 */
export async function answer<I, O, A>(
  req: Request,
  spec: FunctionSpec<I, O, A>,
  makeDeps: (req: Request) => ServeDeps<A>,
  origins: string | undefined,
): Promise<Response> {
  const cors = corsFor(req, spec.web ? webOrigins(origins) : []);
  if (cors.allowed && req.method === 'OPTIONS') return preflight(cors.headers, methodsOf(spec));
  const res = await respond(req, spec, makeDeps(req));
  for (const [name, value] of Object.entries(cors.headers)) res.headers.set(name, value);
  return res;
}

/**
 * Entry point for index.ts. makeDeps runs once per request so secrets are read
 * fresh; it gets the request so an adapter can call RPCs with the caller's token.
 */
export function serve<I, O, A>(
  spec: FunctionSpec<I, O, A>,
  makeDeps: (req: Request) => ServeDeps<A>,
): void {
  Deno.serve((req) => answer(req, spec, makeDeps, Deno.env.get('KV_WEB_ORIGINS')));
}
