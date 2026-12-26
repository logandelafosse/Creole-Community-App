#!/usr/bin/env node
// The owner's first-run steps on a project, after the migrations (K99).
//
//   node scripts/db/bootstrap.mjs invites --env dev|prod --count <n> [--max-uses <m>] [--confirm <prod-ref>]
//   node scripts/db/bootstrap.mjs admin --env dev|prod --email <sign-in email> [--confirm <prod-ref>]
//
// invites: makes a batch of invite codes, keeps only their hashes and prints
// the codes once. They never expire; the admin screen can cancel them. admin: makes the active account that signs in with that
// email the first admin, and the owner of the seeded groups (0061).
//
// Same environment and checks as migrate.mjs: SUPABASE_<ENV>_REF and
// SUPABASE_<ENV>_DB_URL, a URL for another project is refused, and prod needs
// the prod ref typed back (or --confirm). Uses the `pg` npm package, not psql,
// and reads a gitignored .env.<env> file like migrate.mjs. Never prints
// passwords; prints no secret but the new codes.
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { errorMessage, parseBootstrapArgs } from '../../tools/db/bootstrap-lib.mjs';
import { checkTarget, connectHint, envNames, redact } from '../../tools/db/migrate-lib.mjs';
import { loadEnvFile, pgConfig, pgErrorText } from '../../tools/db/pg-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function fail(message) {
  console.error(redact(message));
  process.exit(1);
}

let client;

async function connect(url) {
  client = new pg.Client(pgConfig(url));
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (err) {
    fail(`Could not connect to the database: ${err.message}\n${connectHint(err, url)}`.trim());
  }
}

async function query(text, values) {
  try {
    return await client.query(text, values);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    fail(errorMessage(pgErrorText(err)));
  }
}

async function confirmProd(ref, given) {
  if (given !== undefined) return given === ref;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Writing to PROD. Type the prod project ref to continue: ');
  rl.close();
  return answer.trim() === ref;
}

async function main() {
  const opts = parseBootstrapArgs(process.argv.slice(2));
  if (opts.error) fail(opts.error);
  const envFile = loadEnvFile(root, opts.env);
  if (envFile) console.log(`Read ${envFile}.`);
  const names = envNames(opts.env);
  const ref = process.env[names.ref];
  const url = process.env[names.dbUrl];
  const problems = checkTarget(opts.env, ref, url);
  if (problems.length) fail(problems.join('\n'));
  if (opts.env === 'prod' && !(await confirmProd(ref, opts.confirm))) {
    fail('Stopped: prod needs the prod project ref, typed at the prompt or given with --confirm.');
  }
  console.log(`Target: ${opts.env}${ref ? ` (${ref})` : ''} ${redact(url)}`);
  await connect(url);

  if (opts.command === 'invites') {
    const res = await query('select identity.bootstrap_invite_codes($1, $2) as codes', [
      opts.count,
      opts.maxUses,
    ]);
    const codes = (res.rows[0]?.codes ?? []).filter(Boolean);
    console.log(
      `Made ${codes.length} invite codes, each good for ${opts.maxUses} sign-up(s). ` +
        'Only their hashes are stored; this is the only time they are shown:',
    );
    for (const code of codes) console.log(code);
    return;
  }

  await query('begin');
  const admin = await query('select moderation.bootstrap_admin($1) as account', [opts.email]);
  const account = admin.rows[0]?.account;
  const owner = await query('select groups.bootstrap_owner($1) as groups', [account]);
  await query('commit');
  const groups = owner.rows[0]?.groups;
  console.log(`Admin: account ${account}. Owner of ${groups} seeded group(s) newly set.`);
}

main()
  .then(() => client?.end())
  .catch((err) => fail(err?.stack ?? String(err)));
