// Shared by links.mjs and contact.mjs: reads the arguments and the
// environment, checks the database URL is the named project's, and connects.
// Same environment and checks as scripts/db/migrate.mjs: SUPABASE_<ENV>_REF
// and SUPABASE_<ENV>_DB_URL, from the shell or a gitignored .env.<env> in the
// repo root. Reads only; never prints a password or key.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { parseLookupArgs } from '../../tools/feedback/feedback-lib.mjs';
import { checkTarget, connectHint, envNames, redact } from '../../tools/db/migrate-lib.mjs';
import { loadEnvFile, pgConfig, pgErrorText } from '../../tools/db/pg-lib.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** True when the module at `url` is the script Node was asked to run. */
export const isMain = (url) =>
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(url);

export function fail(message, hide = []) {
  let text = redact(message);
  for (const secret of hide) if (secret) text = text.split(secret).join('***');
  console.error(text);
  process.exit(1);
}

/** { opts, ref, client, query } after the checks; exits with a message on any problem. */
export async function openLookup(argv) {
  const opts = parseLookupArgs(argv);
  if (opts.error) fail(opts.error);
  const envFile = loadEnvFile(root, opts.env);
  if (envFile) console.log(`Read ${envFile}.`);
  const names = envNames(opts.env);
  const ref = process.env[names.ref];
  const url = process.env[names.dbUrl];
  const problems = checkTarget(opts.env, ref, url);
  if (problems.length) fail(problems.join('\n'));
  console.log(`Target: ${opts.env}${ref ? ` (${ref})` : ''} ${redact(url)}`);
  const client = new pg.Client(pgConfig(url));
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (err) {
    fail(`Could not connect to the database: ${err.message}\n${connectHint(err, url)}`.trim());
  }
  const query = async (text, values) => {
    try {
      return await client.query(text, values);
    } catch (err) {
      await client.end().catch(() => {});
      return fail(`Database error:\n${pgErrorText(err)}`);
    }
  };
  return { opts, ref, client, query };
}

/** Whether any item has this reference (both lookups answer null for a missing one). */
export async function referenceExists(query, reference) {
  const res = await query(
    'select exists (select from feedback.submissions where reference = $1) as found',
    [reference],
  );
  return res.rows[0]?.found === true;
}
