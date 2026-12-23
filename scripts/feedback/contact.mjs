#!/usr/bin/env node
// The address to answer one feedback item at (FB14; PRD 3.8).
//
//   node scripts/feedback/contact.mjs --ref <reference> --env dev|prod|local
//
// Calls feedback.contact_for(reference) over the environment's database URL
// (as scripts/db/bootstrap.mjs connects) and prints the address, or "not
// allowed" when the member did not turn on "Let the team email me" (a visitor
// gave no address, or the prune job has cleared it). Reads only. The address
// is personal data: write from your own mailbox, about this item only, and
// never paste it into an issue or a chat. docs/runbook/feedback.md.
import { fail, isMain, openLookup, referenceExists } from './lookup.mjs';

async function main() {
  const { opts, client, query } = await openLookup(process.argv.slice(2));
  if (!(await referenceExists(query, opts.ref))) {
    await client.end();
    fail(`No feedback item has the reference ${opts.ref} (or it is past feedback.keep_days).`);
  }
  const res = await query('select feedback.contact_for($1) as address', [opts.ref]);
  await client.end();
  console.log(res.rows[0]?.address ?? 'not allowed');
}

if (isMain(import.meta.url)) main().catch((err) => fail(err?.stack ?? String(err)));
