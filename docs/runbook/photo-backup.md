# Photo backup

Check `job_photo_backup`. Owner: Logan. Level: ticket. Warns when the daily run is 25 hours old, fails at 28 hours or after one failed run.

## What it means

Supabase's daily backup holds the database, not the photos: "Database backups do not include objects you store via the Storage API" ([Supabase's page](https://supabase.com/docs/guides/platform/backups)). So each day at 10:00 UTC `kv-photo-backup` calls the `photo-backup` function, which copies new photos to a private bucket at [Backblaze B2](https://www.backblaze.com/cloud-storage).

| | |
| --- | --- |
| Copied | Profile, page, group and post photos that the app has a record of (buckets `media` and `posts`) |
| Not copied | Claim proof and feedback screenshots: private papers with a short use |
| A copy is deleted | About 15 days after the photo's record went, by clean-up or an account's erasure (`media.backup_keep_days`, 14, never under 8). That is longer than the 7 days Supabase keeps a database backup on the Pro plan, so a restored database still finds its photos |
| A photo gone from Storage that the app still uses | Its copy stays, and every run fails until it is [put back](#put-lost-photos-back) |

The function is off until its two secrets are set. Then the run is `ok` with `"off": true`, and there is no copy of any photo.

## First checks

1. The last runs: `select started_at, status, stats, error from kernel.job_runs where job = 'photo-backup' order by id desc limit 5;`
2. `stats`: `copied`, `removed` (old copies deleted), `failed` (files that could not be copied or deleted), `overdue` (photos over a day old without a copy), `missing` (photos gone from Storage). `error` names the step and the code:

| Code | It means |
| --- | --- |
| `missing` | Photos the app uses are gone from Storage. [Put them back](#put-lost-photos-back) |
| `overdue` | More new photos than one run copies, or some that can't be read. Run it again by hand (below) |
| `cap_exceeded` | The bucket is full, or a daily limit of the free plan is spent. The first 10 GB are free; see Caps & Alerts in Backblaze |
| `provider_config` | A secret is missing or wrong, the key opens more than one bucket, or the bucket is public. The function's log line `backup_config` or `b2_refused` says which |
| `provider_unavailable`, `timeout`, `network` | Backblaze is down. The next run copies what is left |
| `storage` | Supabase Storage refused a file. The next run tries again |

3. No runs: see [cron job failure](job-failure.md), step 3.

To run it now, from the SQL editor: `select media.backup_tick();`. The answer is in `select status_code, content from net._http_response order by id desc limit 1;` a minute or two later. Every step is safe to repeat.

## Put lost photos back

1. Which: `select * from media.backup_missing();`. Find out why they went before you go on, so that they don't go again.
2. `select media.backup_tick(true);`. It checks each copy against its checksum, writes it back under its own name, and overwrites nothing. The answer (above) says how many it `found`, `restored` and `failed`.
3. More than about a thousand: run it again until `found` is 0.

If the whole Supabase project is lost, restore the database to a new project first, with the Storage buckets that its migrations make, set the two secrets there, then do the steps above.

After any restore of the database to an earlier day, the database no longer knows of the copies made since that day, so nothing would delete them. Put lost photos back, then start a new bucket: do steps 2 to 4 of [turning it on](#turn-it-on) with a new bucket and key, run `delete from media.backups;`, run the backup until `overdue` is 0, and delete the old bucket.

## Turn it on

Per hosted project, each with its own bucket and key. Values go only where this list says, never in chat, the repo or a log.

1. Run the `migrate` job and then the `functions` job ([Run the steps from GitHub](../deployment.md#run-the-steps-from-github)).
2. At Backblaze, make an account with B2 (the first 10 GB are free, and the sign-up page asks for no card). Pick a US region: it can't be changed later. Turn on two-step sign-in.
3. Make a bucket: **Private**, default encryption on, Object Lock off (a locked copy could not be deleted when a member leaves). In its lifecycle settings, keep all versions, the default.
4. Under Application Keys, add a key. Allow access to **that bucket only**, type Read and Write, no name prefix and no duration. The key is shown once.
5. In the Supabase dashboard, Edge Functions, Secrets: `KV_BACKUP_B2_KEY_ID` (the keyID) and `KV_BACKUP_B2_KEY` (the applicationKey).
6. Run it: `select media.backup_tick();`. The answer should say `"off":false` and no `failed`. `provider_config` means step 3 or 4 went another way.
7. Try a restore, once per project, with a test photo of your own: after a run has copied it, delete the file in the dashboard (Storage), then [put it back](#put-lost-photos-back) and look at it in the app.

Before launch, the [privacy policy](../legal/privacy-policy.md) must name Backblaze and say how long copies last. The draft does.
