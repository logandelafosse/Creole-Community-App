// Pure helpers for scripts/db/migrate.mjs (tested in tools/__tests__).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const ENVS = ['dev', 'prod', 'local'];

/** Env var names the runner reads for one environment. */
export function envNames(env) {
  const up = env.toUpperCase();
  return {
    ref: `SUPABASE_${up}_REF`,
    dbUrl: `SUPABASE_${up}_DB_URL`,
    apiUrl: `SUPABASE_${up}_URL`,
    publishableKey: `SUPABASE_${up}_PUBLISHABLE_KEY`,
  };
}

/** Hide the password in a connection URL, up to the last @: a password can hold one too. */
export function redact(text) {
  return String(text).replace(/(postgres(?:ql)?:\/\/[^:/@\s]+:)\S+@/gi, '$1***@');
}

/** Project ref from a direct (db.<ref>.supabase.co) or pooler (postgres.<ref>@...) URL. */
export function refFromUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) return null;
  const host = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
  if (host) return host[1];
  const user = /^[a-z_]+\.([a-z0-9]{20})$/.exec(decodeURIComponent(u.username));
  if (user && /\.pooler\.supabase\.com$/.test(u.hostname)) return user[1];
  return null;
}

/** True for a URL on this machine: localhost, 127.0.0.1, or a Unix socket. */
export function isLocalUrl(url) {
  // ?host= and ?service= override the address, so only a socket folder may stand there.
  if (/[?&](hostaddr|service)=|[?&]host=(?!\/|%2F)/i.test(String(url))) return false;
  return /^postgres(ql)?:\/\/([^@/?]*@)?(localhost|127\.0\.0\.1)?(:\d+)?(\/|\?|$)/.test(
    String(url),
  );
}

// The password runs from the user's ":" to the "@" before a Supabase host. Finding the host first
// keeps an "@" or "/" in the password, or later in the address, from cutting it in the wrong place.
const PASSWORD =
  /^postgres(?:ql)?:\/\/[^:/@\s]+:(.*?)@(?:db\.[a-z0-9]{20}\.supabase\.co|[a-z0-9-]+\.pooler\.supabase\.com)(?=[:/?]|$)/;

/** What is wrong with the password as written in a database URL, or null. Never repeats it. */
export function passwordProblem(url) {
  const m = PASSWORD.exec(String(url).trim());
  if (!m) return null;
  if (/^\[.*\]$/.test(m[1])) {
    return (
      "has square brackets around the password. They are part of the dashboard's template: " +
      'remove them. (If the password really has them, write %5B and %5D.)'
    );
  }
  if (/[/?#\s]|%(?![0-9a-f]{2})/i.test(m[1])) {
    return (
      'has a password with a character that must be encoded in a URL: write / as %2F, ? as %3F, ' +
      '# as %23, % as %25 and a space as %20.'
    );
  }
  return null;
}

/** What to try after a failed connection, or '' when the error speaks for itself. */
export function connectHint(err, url) {
  const code = err?.code ?? err?.errors?.[0]?.code;
  const message = String(err?.message ?? '');
  const host = /@([^@/:?]+)(?::\d+)?(?:[/?]|$)/.exec(String(url))?.[1] ?? '';
  const unreachable =
    ['ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'ETIMEDOUT'].includes(code) ||
    /timeout expired/i.test(message);
  if (unreachable && /^db\.[a-z0-9]{20}\.supabase\.co$/.test(host)) {
    return (
      'The direct address only works over IPv6. On an IPv4 network, use the Session pooler ' +
      'address instead: in the dashboard, Connect, then Session pooler.'
    );
  }
  const pooler = /\.pooler\.supabase\.com$/.test(host);
  if (pooler && (code === 'ENOTFOUND' || /tenant(?: or |\/)user .*not found/i.test(message))) {
    return (
      'The pooler does not know this project. Copy the whole address from the dashboard (Connect, ' +
      'Session pooler): the user is postgres.<project ref>, and the aws-<number>-<region> part of ' +
      'the host differs between projects.'
    );
  }
  if (code === '28P01' || /password authentication failed/i.test(message)) {
    return (
      'The database refused the password. It is the database password, not the one for the ' +
      'Supabase account. Trying again with the same one will not help.'
    );
  }
  return '';
}

/** The app's own project for an environment, from apps/mobile/backends.json; null when unknown. */
function appProject(env) {
  // Read as a file: importing JSON needs different syntax in different Node versions.
  const file = new URL('../../apps/mobile/backends.json', import.meta.url);
  const backend = JSON.parse(readFileSync(file, 'utf8'))[
    env === 'prod' ? 'production' : 'development'
  ];
  return /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(backend?.url ?? '')?.[1] ?? null;
}

/**
 * Problems with the env/URL pair; empty when the URL points at that env's project. The ref
 * and the URL come from the same .env file, so a copied file agrees with itself: the ref is
 * also compared with the app's other project. A project of your own is fine for either.
 */
export function checkTarget(env, expectedRef, url) {
  if (!ENVS.includes(env)) return [`Unknown env "${env}". Use --env dev or --env prod.`];
  const names = envNames(env);
  if (env === 'local') {
    if (!url) return [`${names.dbUrl} is not set.`];
    return isLocalUrl(url) ? [] : [`${names.dbUrl} must point at this machine for --env local.`];
  }
  if (!expectedRef) return [`${names.ref} is not set.`];
  const [other, mine, theirs] = env === 'dev' ? ['prod', 'dev', 'live'] : ['dev', 'live', 'dev'];
  if (expectedRef === appProject(other)) {
    return [
      `${names.ref} is the ${theirs} project in apps/mobile/backends.json, not ${mine}. ` +
        `Put the ${mine} project's values in .env.${env}, or use --env ${other}.`,
    ];
  }
  if (!url) return [`${names.dbUrl} is not set.`];
  const password = passwordProblem(url);
  if (password) return [`${names.dbUrl} ${password}`];
  const ref = refFromUrl(url);
  if (!ref) return [`${names.dbUrl} is not a Supabase database URL.`];
  if (ref !== expectedRef) {
    return [`${names.dbUrl} points at project ${ref}, but ${names.ref} is ${expectedRef}.`];
  }
  return [];
}

export function checksum(sql) {
  return createHash('sha256').update(sql).digest('hex');
}

/**
 * files: [{ version, name, sql }] sorted; applied: [{ version, sql }].
 * Returns what would run and what is wrong with the history.
 */
export function planMigrations(files, applied) {
  const byVersion = new Map(applied.map((a) => [a.version, a]));
  const local = new Set(files.map((f) => f.version));
  const pending = [];
  const changed = [];
  for (const f of files) {
    const a = byVersion.get(f.version);
    if (!a) pending.push(f);
    else if (checksum(a.sql) !== checksum(f.sql)) changed.push(f.version);
  }
  const missing = applied.map((a) => a.version).filter((v) => !local.has(v));
  const lastApplied = applied
    .map((a) => a.version)
    .sort()
    .at(-1);
  const outOfOrder = lastApplied
    ? pending.filter((f) => f.version < lastApplied).map((f) => f.version)
    : [];
  const problems = [
    ...changed.map((v) => `Migration ${v} changed after it was applied.`),
    ...missing.map((v) => `Migration ${v} is applied but its file is missing.`),
    ...outOfOrder.map((v) => `Migration ${v} is older than the last applied one (${lastApplied}).`),
  ];
  return { pending, problems };
}

/**
 * For local runs without the Supabase image: pg_cron and pg_net are usually
 * missing, so stand in their empty schemas. Never used for dev or prod.
 */
export function withStandins(sql) {
  return sql
    .replace(/^create extension if not exists pg_cron[^;]*;/gm, 'create schema if not exists cron;')
    .replace(/^create extension if not exists pg_net[^;]*;/gm, 'create schema if not exists net;');
}

/** Parse "0001_kernel.sql" into { version, name }. */
export function parseFileName(file) {
  const m = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
  return m ? { version: m[1], name: m[2] } : null;
}

/**
 * Schemas PostgREST exposes, read from its error for an unknown profile, or
 * null. Keeps the whole rest of the line, so an unusual name is never dropped.
 */
export function exposedFromError(body) {
  if (body?.code !== 'PGRST106') return null;
  for (const text of [body.hint, body.message]) {
    const m = /(?:following|exposed):(.*)$/is.exec(text ?? '');
    const names = m?.[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (names?.length) return names;
  }
  return null;
}

/** The verify issue for a readExposedSchemas result, or null when only `api` is exposed. */
export function exposedIssue({ schemas, error }) {
  if (!schemas) return `exposed_schemas|could not read the list: ${error}`;
  if (schemas.length === 1 && schemas[0] === 'api') return null;
  return `exposed_schemas|${schemas.join(', ')} (expected only api)`;
}

/** What an API error says, on one line: code, message and hint, or the raw text. */
function apiErrorText(status, text, body) {
  const said =
    typeof body === 'object' && body
      ? [body.message, body.hint]
          .filter(Boolean)
          .map((s) => String(s).replace(/\.$/, ''))
          .join('. ')
      : '';
  const line = (said ? `${said}.` : text).replace(/\s+/g, ' ').trim().slice(0, 300);
  return `HTTP ${status}${body?.code ? ` ${body.code}` : ''}${line ? `: ${line}` : ''}`;
}

/**
 * Ask a hosted project which schemas its API exposes: { schemas } or { error }.
 * Names a schema that doesn't exist, so PostgREST refuses and lists the real
 * ones. The path must not be the root: Supabase keeps /rest/v1/ for secret keys.
 * The error never holds the key or the address.
 */
export async function readExposedSchemas(url, publishableKey) {
  // Checked first because fetch repeats a bad address or header in its message.
  const base = URL.canParse(url) ? new URL(url) : null;
  if (!base || !/^https?:$/.test(base.protocol) || base.username || base.password) {
    return { error: 'the project URL must look like https://<ref>.supabase.co' };
  }
  if (!/^[\x21-\x7e]+$/.test(publishableKey)) {
    return { error: 'the publishable key has a space, a line break or another odd character' };
  }
  let res;
  let text;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/kv_no_such_relation`, {
      headers: { apikey: publishableKey, 'Accept-Profile': 'kv_no_such_schema' },
      signal: AbortSignal.timeout(15_000),
    });
    text = (await res.text()).replaceAll(publishableKey, '***');
  } catch (err) {
    return { error: `the request failed: ${err.cause?.message || err.cause?.code || err.message}` };
  }
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: apiErrorText shows the text itself.
  }
  const schemas = body && exposedFromError(body);
  return schemas ? { schemas } : { error: apiErrorText(res.status, text, body) };
}
