// Outside calls for ping. Only the clock here; a real function's adapter wraps
// the one RPC it calls through the service client.

import type { PingAdapter } from './handler.ts';

export function makeAdapter(): PingAdapter {
  return { now: () => new Date() };
}
