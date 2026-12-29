// Outside calls shared by adapters: function secrets and the service client.
// Only adapter.ts and index.ts files import this module; handlers stay pure.
// Secret names are listed in docs/agents/session-facts.md. Values never appear
// in the repo or in logs.

import { createClient } from '@supabase/supabase-js';
import type { CallerDeps } from './caller.ts';

export interface Env {
  get(name: string): string | undefined;
}

export const denoEnv: Env = { get: (name) => Deno.env.get(name) };

export function requireEnv(env: Env, name: string): string {
  const value = env.get(name);
  if (!value) throw new Error(`Missing function secret ${name}`);
  return value;
}

/** A service-role client for the `api` schema. It bypasses RLS: call RPCs only. */
export function serviceClient(env: Env = denoEnv) {
  return createClient(
    requireEnv(env, 'SUPABASE_URL'),
    requireEnv(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    {
      db: { schema: 'api' },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    },
  );
}

export type ServiceClient = ReturnType<typeof serviceClient>;

/** An `api` client acting as the caller (their Authorization header), so auth.uid() is theirs. */
export function memberClient(env: Env, authorization: string) {
  return createClient(requireEnv(env, 'SUPABASE_URL'), requireEnv(env, 'SUPABASE_ANON_KEY'), {
    db: { schema: 'api' },
    global: { headers: { authorization } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** A client with the public key and no account, as the app has before someone signs in. */
export function visitorClient(env: Env) {
  return createClient(requireEnv(env, 'SUPABASE_URL'), requireEnv(env, 'SUPABASE_ANON_KEY'), {
    db: { schema: 'api' },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function callerDeps(env: Env, client: ServiceClient): CallerDeps {
  return {
    cronSecret: env.get('KV_CRON_SECRET'),
    serviceKey: env.get('SUPABASE_SERVICE_ROLE_KEY'),
    verifyMember: async (token) => {
      const { data, error } = await client.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
  };
}
