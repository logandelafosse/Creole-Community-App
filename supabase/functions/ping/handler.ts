// ping: the sample function. A service caller gets back the server time and
// an optional echo. It exists to show the handler/adapter split and to give
// deploys a harmless smoke test.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface PingInput {
  echo: string | null;
}

export interface PingOutput {
  pong: true;
  at: string;
  echo: string | null;
}

export interface PingAdapter {
  now(): Date;
}

export const MAX_ECHO = 100;

export function parse(body: unknown): Result<PingInput> {
  if (body === null) return ok({ echo: null });
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  const echo = (body as { echo?: unknown }).echo;
  if (echo === undefined || echo === null) return ok({ echo: null });
  if (typeof echo !== 'string' || echo.length > MAX_ECHO) return err('invalid');
  return ok({ echo });
}

export function handle(input: PingInput, adapter: PingAdapter): Promise<Result<PingOutput>> {
  return Promise.resolve(ok({ pong: true, at: adapter.now().toISOString(), echo: input.echo }));
}

export const spec: FunctionSpec<PingInput, PingOutput, PingAdapter> = {
  name: 'ping',
  callers: ['service'],
  parse,
  handle,
};
