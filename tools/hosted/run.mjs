#!/usr/bin/env node
// Runs one job on the hosted dev or live project from GitHub Actions, so that
// nobody needs a computer with the project's passwords. Started only by the
// "Hosted project" workflow. How to use it: docs/agents/hosted-jobs.md.
//
//   node tools/hosted/run.mjs guard dev|live        is the GitHub environment set up safely?
//   node tools/hosted/run.mjs check dev|live        pending migrations, and verify if there are none
//   node tools/hosted/run.mjs migrate dev|live      apply the migrations, then verify
//   node tools/hosted/run.mjs library dev|live      load data/library/nouzot.json
//   node tools/hosted/run.mjs functions dev|live    deploy every Edge Function
//   node tools/hosted/run.mjs cron-secret dev|live  make (or replace) the scheduled jobs' secret
//   node tools/hosted/run.mjs sentry-check dev      what differs in Sentry from tools/sentry/definition.mjs
//   node tools/hosted/run.mjs sentry dev            make Sentry match that file
//
// The repo is public, so its logs are too: nothing here prints a secret, a
// database row, or what the database says about one.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTarget, redact } from '../db/migrate-lib.mjs';
import {
  TARGETS,
  environmentProblems,
  jobProblems,
  maskCommand,
  passwordsIn,
  refOf,
  scriptArgs,
  scriptEnv,
} from './hosted-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const backends = JSON.parse(readFileSync(path.join(root, 'apps/mobile/backends.json'), 'utf8'));

function fail(message) {
  console.error(redact(message));
  process.exit(1);
}

/** Runs a program with only the environment given here. Stops when it fails. */
function run(command, args, env, { capture = false } = {}) {
  const res = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  });
  if (capture && res.stdout) process.stdout.write(res.stdout);
  if (res.error) fail(`Could not run ${command}: ${res.error.message}`);
  if (res.status !== 0) process.exit(res.status ?? 1);
  return res.stdout ?? '';
}

async function github(route) {
  const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const res = await fetch(`${base}/repos/${process.env.GITHUB_REPOSITORY}/${route}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GH_TOKEN}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) fail(`GitHub answered ${res.status} for ${route}.`);
  return res.json();
}

async function guard(target) {
  const environment = await github(`environments/${target}`);
  if (!environment) fail(`There is no GitHub environment "${target}" yet. Nothing was run.`);
  const rules = environment.deployment_branch_policy?.custom_branch_policies
    ? await github(`environments/${target}/deployment-branch-policies?per_page=100`)
    : null;
  const problems = environmentProblems(
    target,
    environment,
    rules?.branch_policies,
    process.env.GITHUB_REPOSITORY_OWNER,
  );
  if (problems.length) {
    fail(
      `The GitHub environment "${target}" isn't safe to use, so nothing was run:\n` +
        problems.map((p) => `  ${p}`).join('\n'),
    );
  }
  if (environment.can_admins_bypass === undefined) {
    console.log("GitHub didn't say whether administrators can bypass the rules. Look in Settings.");
  }
  console.log(`The GitHub environment "${target}" is set up safely.`);
}

/** Sets one Edge Function secret. Says only the status: the answer could repeat the value. */
async function setFunctionSecret(ref, name, value) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/secrets`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify([{ name, value }]),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return;
  const hint = [401, 403].includes(res.status)
    ? ' The token must reach this project and may write Edge function secrets.'
    : '';
  const err = new Error(`Supabase answered ${res.status} for the secret ${name}.${hint}`);
  // A refusal changed nothing; after a server error or no answer, nobody can tell.
  err.refused = res.status < 500;
  throw err;
}

/**
 * One new random value, in the function secret and in Vault, seen by nobody.
 * The database goes last and in one transaction: if anything fails after the
 * function secret changed, the two differ until this job runs again.
 */
async function cronSecret(target, backend) {
  const { default: pg } = await import('pg');
  const { pgConfig, pgErrorText } = await import('../db/pg-lib.mjs');
  const ref = refOf(backend);
  const url = process.env.SUPABASE_DB_URL;
  const wrong = checkTarget(TARGETS[target].env, ref, url);
  if (wrong.length) fail(wrong.join('\n'));

  // Only GitHub's log hides a value that it is told to; a terminal or a transcript doesn't.
  if (process.env.GITHUB_ACTIONS !== 'true') fail('cron-secret runs on GitHub only.');

  const value = randomBytes(32).toString('hex');
  console.log(maskCommand(value));
  const client = new pg.Client(pgConfig(url));
  client.on('error', () => {});
  let changed = false;
  try {
    await client.connect();
    await client.query('begin');
    const { rows } = await client.query(
      `select id, name from vault.secrets where name in ('kv_cron_secret', 'kv_functions_url')`,
    );
    const idOf = Object.fromEntries(rows.map((r) => [r.name, r.id]));
    const store = (name, text) =>
      idOf[name]
        ? client.query('select vault.update_secret($1::uuid, $2)', [idOf[name], text])
        : client.query('select vault.create_secret($1, $2)', [text, name]);
    await store('kv_functions_url', `${backend.url.replace(/\/$/, '')}/functions/v1`);
    await store('kv_cron_secret', value);
    // The scheduled jobs start now; one that never ran must not count as late already.
    if (!idOf.kv_cron_secret) await client.query('update ops.expectations set created_at = now()');
    changed = true;
    await setFunctionSecret(ref, 'KV_CRON_SECRET', value);
    await client.query('commit');
  } catch (err) {
    fail(
      `${err?.code && err?.severity ? pgErrorText(err, true) : err.message}\n` +
        (changed && !err.refused
          ? 'The function secret may have changed, and the database did not. Run this job again now.'
          : 'Nothing was changed.'),
    );
  } finally {
    await client.end().catch(() => {});
  }
  console.log(
    `${target}: a new secret is in KV_CRON_SECRET and in Vault. Scheduled jobs use it from the next minute.`,
  );
}

const [job, target] = process.argv.slice(2);
if (job === 'guard' && Object.hasOwn(TARGETS, target ?? '')) {
  await guard(target);
  process.exit(0);
}
const problems = jobProblems(job, target, process.env);
if (problems.length) fail(problems.join('\n'));

const backend = backends[TARGETS[target].variant];
if (process.env.GITHUB_ACTIONS === 'true') {
  for (const password of passwordsIn(process.env.SUPABASE_DB_URL ?? '')) {
    console.log(maskCommand(password));
  }
}
const script = (file, args, { writes, capture } = {}) =>
  run(
    process.execPath,
    [`scripts/db/${file}`, ...scriptArgs(target, backend, args, writes)],
    scriptEnv(target, backend, process.env),
    { capture },
  );

if (job === 'check') {
  const plan = script('migrate.mjs', ['plan'], { capture: true });
  if (plan.includes('Nothing to apply.')) script('migrate.mjs', ['verify']);
  else console.log('Verify runs once these are applied.');
} else if (job === 'migrate') {
  script('migrate.mjs', ['apply'], { writes: true });
  script('migrate.mjs', ['verify']);
} else if (job === 'library') {
  script('import-library.mjs', [], { writes: true });
} else if (job === 'functions') {
  run('supabase', ['functions', 'deploy', '--use-api', '--project-ref', refOf(backend)], {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    SUPABASE_ACCESS_TOKEN: process.env.SUPABASE_ACCESS_TOKEN,
  });
} else if (job === 'cron-secret') {
  await cronSecret(target, backend);
} else if (job === 'sentry-check' || job === 'sentry') {
  const { client, sync } = await import('../sentry/sync.mjs');
  const definition = await import('../sentry/definition.mjs');
  const fine = await sync({
    call: client({ token: process.env.SENTRY_SETUP_TOKEN }),
    definition,
    healthUrl: `${backend.url.replace(/\/$/, '')}/functions/v1/health`,
    write: job === 'sentry',
  });
  if (!fine) fail('Sentry refused some of it (above). The rest is as it says.');
}
