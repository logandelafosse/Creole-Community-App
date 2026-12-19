#!/usr/bin/env node
// The owner's first-run steps on a project, after the migrations (K99).
//
//   node scripts/db/bootstrap.mjs invites --env dev|prod --count <n> [--max-uses <m>] [--confirm <prod-ref>]
//   node scripts/db/bootstrap.mjs admin --env dev|prod --email <sign-in email> [--confirm <prod-ref>]
//
// invites: makes a batch of invite codes, keeps only their hashes and prints
// the codes once. admin: makes the active account that signs in with that
// email the first admin, and the owner of the seeded groups (0061).
//
// Same environment and checks as migrate.mjs: SUPABASE_<ENV>_REF and
// SUPABASE_<ENV>_DB_URL, a URL for another project is refused, and prod needs
// the prod ref typed back (or --confirm). Needs psql. Never prints passwords;
// prints no secret but the new codes.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { errorMessage, parseBootstrapArgs } from '../../tools/db/bootstrap-lib.mjs';
import { checkTarget, envNames, redact } from '../../tools/db/migrate-lib.mjs';

function fail(message) {
  console.error(redact(message));
  process.exit(1);
}

function psql(url, sql, vars) {
  const args = [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'];
  for (const [name, value] of Object.entries(vars)) args.push('-v', `${name}=${value}`);
  const res = spawnSync('psql', args, {
    input: sql,
    encoding: 'utf8',
    env: { ...process.env, PGCONNECT_TIMEOUT: '15' },
  });
  if (res.error) fail(`Could not run psql: ${res.error.message}`);
  if (res.status !== 0) fail(errorMessage(res.stderr));
  return res.stdout.trim();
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
  const names = envNames(opts.env);
  const ref = process.env[names.ref];
  const url = process.env[names.dbUrl];
  const problems = checkTarget(opts.env, ref, url);
  if (problems.length) fail(problems.join('\n'));
  if (opts.env === 'prod' && !(await confirmProd(ref, opts.confirm))) {
    fail('Stopped: prod needs the prod project ref, typed at the prompt or given with --confirm.');
  }
  console.log(`Target: ${opts.env}${ref ? ` (${ref})` : ''} ${redact(url)}`);

  if (opts.command === 'invites') {
    const out = psql(
      url,
      "select array_to_string(identity.bootstrap_invite_codes(:count, :max_uses), E'\\n');",
      { count: opts.count, max_uses: opts.maxUses },
    );
    const codes = out.split('\n').filter(Boolean);
    console.log(
      `Made ${codes.length} invite codes, each good for ${opts.maxUses} sign-up(s). ` +
        'Only their hashes are stored; this is the only time they are shown:',
    );
    for (const code of codes) console.log(code);
    return;
  }

  const out = psql(
    url,
    [
      'begin;',
      "select moderation.bootstrap_admin(:'email') as account \\gset",
      "select :'account' || '|' || groups.bootstrap_owner(:'account');",
      'commit;',
    ].join('\n'),
    { email: opts.email },
  );
  const [account, groups] = out.split('|');
  console.log(`Admin: account ${account}. Owner of ${groups} seeded group(s) newly set.`);
}

main().catch((err) => fail(err?.stack ?? String(err)));
