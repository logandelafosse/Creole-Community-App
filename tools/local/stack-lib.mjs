// Pure helpers for tools/local/stack.mjs (tested in tools/__tests__/local-stack.test.js).

/** Supabase CLI version for the local stack; CI pins the same one. */
export const CLI_VERSION = '2.122.1';

/** App settings from `supabase status -o json`, with the API host swapped if asked. */
export function appEnv(status, host) {
  const url = status.API_URL;
  const key = status.PUBLISHABLE_KEY || status.ANON_KEY;
  if (!url || !key)
    throw new Error('supabase status gave no API URL or key. Is the stack running?');
  const api = new URL(url);
  if (host) api.hostname = host;
  return {
    EXPO_PUBLIC_SUPABASE_URL: api.origin,
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
  };
}

/** The apps/mobile/.env.local file for those settings. */
export function envFile(env) {
  const lines = [
    '# Written by `npm run local:start` / `npm run local:env`. Points the app at',
    '# the local Supabase stack. Delete this file to build without a backend.',
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Reads `--host <name>` from the arguments. */
export function hostArg(args) {
  const i = args.indexOf('--host');
  if (i === -1) return undefined;
  const host = args[i + 1];
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) throw new Error('--host needs a host name or IP.');
  return host;
}
