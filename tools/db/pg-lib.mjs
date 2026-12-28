// Pure helpers for the database scripts in scripts/db that talk to Postgres
// through the `pg` npm package instead of the psql binary (tested in
// tools/__tests__). Nothing here connects or prints.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** KEY=VALUE lines of a .env file; blank lines and # comments skipped. */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, '').trim();
    out[m[1]] = value;
  }
  return out;
}

/**
 * Loads `.env.<env>` from the repo root into `target` (process.env) when the
 * file exists. A variable already set in the shell wins. Returns the file's
 * name, or null when there is none. The file is gitignored (`.env.*`).
 */
export function loadEnvFile(root, env, target = process.env) {
  if (!/^[a-z]+$/.test(env ?? '')) return null;
  const file = path.join(root, `.env.${env}`);
  if (!existsSync(file)) return null;
  const values = parseEnvFile(readFileSync(file, 'utf8'));
  for (const [key, value] of Object.entries(values)) {
    if (target[key] === undefined || target[key] === '') target[key] = value;
  }
  return `.env.${env}`;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);
const SSL_PARAMS = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl', 'uselibpqcompat'];

/**
 * Client settings for `new pg.Client(...)`. TLS follows psql's default: off
 * for a local database or `sslmode=disable`, otherwise encrypted. With
 * `sslmode=verify-full` and `sslrootcert=<file>` the server's certificate is
 * checked against that file; otherwise, as psql does by default, it isn't.
 */
export function pgConfig(url, readFile = readFileSync) {
  const u = new URL(url);
  const mode = u.searchParams.get('sslmode');
  const rootCert = u.searchParams.get('sslrootcert');
  for (const p of SSL_PARAMS) u.searchParams.delete(p);
  let ssl;
  if (mode === 'disable' || (LOCAL_HOSTS.has(u.hostname) && mode !== 'require')) ssl = false;
  else if (mode === 'verify-full' && rootCert) ssl = { ca: readFile(rootCert, 'utf8') };
  else ssl = { rejectUnauthorized: false };
  return { connectionString: u.toString(), ssl, connectionTimeoutMillis: 15000 };
}

/**
 * psql -t -A style text from a query result (or the last of several, for a
 * script of many statements): one line per row, columns joined with "|".
 * Rows must come back as arrays (rowMode 'array').
 */
export function rowsText(result) {
  const last = Array.isArray(result) ? result.at(-1) : result;
  const rows = last?.rows ?? [];
  return rows
    .map((row) => (Array.isArray(row) ? row : Object.values(row)).map(cellText).join('|'))
    .join('\n');
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value === true) return 't';
  if (value === false) return 'f';
  // json and jsonb come back parsed; print them as psql would, as JSON text.
  if (typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
  return String(value);
}

/**
 * One line for a Postgres error, as psql would show it: "ERROR:  message". Any
 * part of it can repeat a member's data, so a public log (KV_PUBLIC_LOG=1, set
 * by tools/hosted/run.mjs) gets the code and the names of our own objects only.
 */
export function pgErrorText(err, publicLog = process.env.KV_PUBLIC_LOG === '1') {
  if (!err) return 'unknown error';
  if (publicLog) {
    const where = ['schema', 'table', 'column', 'constraint']
      .filter((part) => err[part])
      .map((part) => `, ${part} ${err[part]}`)
      .join('');
    return (
      `${err.severity ?? 'ERROR'}:  code ${err.code ?? 'unknown'}${where}\n` +
      "The log is public, so the rest is left out. It is in the project's Postgres logs."
    );
  }
  const parts = [`${err.severity ?? 'ERROR'}:  ${err.message ?? String(err)}`];
  if (err.detail) parts.push(`DETAIL:  ${err.detail}`);
  if (err.hint) parts.push(`HINT:  ${err.hint}`);
  if (err.where) parts.push(`CONTEXT:  ${err.where}`);
  return parts.join('\n');
}
