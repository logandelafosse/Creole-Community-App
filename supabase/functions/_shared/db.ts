// Calling api RPCs from an adapter. Errors become Result codes the same way as
// in packages/kernel: an RPC's `raise exception 'kv:<code>'` gives <code>.

import { err, ok, type Result } from './result.ts';

export interface RpcError {
  code?: string;
  message?: string;
}

export type RpcCall = (
  fn: string,
  args?: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: RpcError | null }>;

const BY_CODE: Record<string, string> = {
  '42501': 'forbidden',
  '23505': 'conflict',
  '23503': 'not_found',
  '23514': 'invalid',
  '57014': 'timeout',
  '40001': 'retry',
  '40P01': 'retry',
  PGRST202: 'not_found',
  PGRST301: 'unauthenticated',
  PGRST302: 'unauthenticated',
  PGRST303: 'unauthenticated',
};

export function rpcErrorCode(error: RpcError): string {
  const reason = /^kv:([a-z][a-z0-9_]*)$/.exec(error.message ?? '');
  if (reason?.[1]) return reason[1];
  const mapped = error.code ? BY_CODE[error.code] : undefined;
  if (mapped) return mapped;
  if (!error.code && /^(TypeError|FetchError):/.test(error.message ?? '')) return 'network';
  return 'unknown';
}

/** Calls an api RPC and returns its data as a Result. Never throws. */
export async function callRpc<T>(
  call: RpcCall,
  fn: string,
  args: Record<string, unknown> = {},
): Promise<Result<T>> {
  try {
    const { data, error } = await call(fn, args);
    return error ? err(rpcErrorCode(error)) : ok(data as T);
  } catch {
    return err('network');
  }
}
