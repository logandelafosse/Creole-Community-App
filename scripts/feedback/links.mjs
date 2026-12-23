#!/usr/bin/env node
// Short-lived links to one feedback item's screenshots (FB14; PRD 3.5).
//
//   node scripts/feedback/links.mjs --ref <reference> --env dev|prod|local
//
// Calls feedback.screenshots_for(reference) over the environment's database
// URL (as scripts/db/bootstrap.mjs connects), reads how long a link lasts
// (feedback.screenshot_link_seconds in kernel.config, 600 when unset, kept
// between 60 and 3600), then asks Storage for one signed link per screenshot
// and prints them. Storage needs SUPABASE_<ENV>_URL (https://<ref>.supabase.co
// with no port, checked against SUPABASE_<ENV>_REF before the key is sent; for
// --env local, an address on this machine) and
// SUPABASE_<ENV>_SERVICE_ROLE_KEY (the project's service role or secret key),
// from the shell or the gitignored .env.<env>. Never prints the key or a
// password. Anyone with a link can open that screenshot until it expires: open
// it yourself, and never paste it into an issue or a chat. docs/runbook/feedback.md.
import {
  checkApi,
  hideKey,
  linkSeconds,
  serviceKeyName,
  signedLink,
  signRequest,
} from '../../tools/feedback/feedback-lib.mjs';
import { fail, isMain, openLookup, referenceExists } from './lookup.mjs';

async function main() {
  const { opts, ref, client, query } = await openLookup(process.argv.slice(2));
  const apiUrl = process.env[`SUPABASE_${opts.env.toUpperCase()}_URL`];
  const key = process.env[serviceKeyName(opts.env)];
  const problems = checkApi(opts.env, ref, apiUrl, key);
  if (problems.length) {
    await client.end();
    fail(problems.join('\n'), [key]);
  }
  if (!(await referenceExists(query, opts.ref))) {
    await client.end();
    fail(`No feedback item has the reference ${opts.ref} (or it is past feedback.keep_days).`);
  }
  const shots = await query('select bucket, path from feedback.screenshots_for($1)', [opts.ref]);
  const setting = await query(
    "select kernel.config_int('feedback.screenshot_link_seconds', 600) as seconds",
  );
  await client.end();
  if (shots.rows.length === 0) {
    console.log(
      'No screenshots: none were sent, or the prune job let them go after feedback.screenshot_keep_days.',
    );
    return;
  }
  const seconds = linkSeconds(setting.rows[0]?.seconds);
  let failed = 0;
  for (const [i, row] of shots.rows.entries()) {
    const req = signRequest(apiUrl, row.bucket, row.path, seconds, key);
    let link = null;
    let why = '';
    try {
      const res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body });
      const answer = await res.json().catch(() => null);
      link = res.ok ? signedLink(apiUrl, answer) : null;
      if (!link) why = `Storage answered ${res.status} ${answer?.message ?? answer?.error ?? ''}`;
    } catch (err) {
      why = `Storage could not be reached: ${err.message}`;
    }
    if (link) console.log(`Screenshot ${i + 1}: ${link}`);
    else {
      failed += 1;
      console.error(hideKey(`Screenshot ${i + 1}: no link. ${why}`.trim(), key));
    }
  }
  console.log(`Links last ${seconds} seconds. Open them yourself; don't paste them anywhere.`);
  if (failed) process.exit(1);
}

const keys = () =>
  Object.entries(process.env)
    .filter(([name]) => name.endsWith('_SERVICE_ROLE_KEY'))
    .map(([, value]) => value);

if (isMain(import.meta.url)) main().catch((err) => fail(err?.stack ?? String(err), keys()));
