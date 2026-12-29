# Photo backup

Check `job_photo_backup`. Owner: Logan. Level: ticket. Warns when the daily run is 25 hours old, fails at 28 hours or after one failed run.

## What it means

Supabase's daily backup holds the database, not the photos. The database only lists them: after a restore the list is back, and the files may not be ([Supabase's page](https://supabase.com/docs/guides/platform/backups)). So each day at 10:00 UTC `kv-photo-backup` calls the `photo-backup` function, which copies new photos to a private bucket at [Backblaze B2](https://www.backblaze.com/cloud-storage).

| | |
| --- | --- |
| Copied | Profile, page, group and post photos that the app has a record of (buckets `media` and `posts`) |
| Not copied | Claim proof and feedback screenshots: private papers with a short use |
| A copy is deleted | About 15 days after the photo's record went, by clean-up or an account's erasure (`media.backup_keep_days`, 14, never under 8). That is longer than the 7 days Supabase keeps a database backup on the Pro plan, so a restored database still finds its photos |
| The copy of a photo in use | Never deleted |

The function is off until its two secrets are set. Then the run is `ok` with `"off": true`, and no photo has a copy.

**What the check can't see:** a file gone from Storage while the database still lists it, once it has a copy. That is what a restored database looks like, so always [put lost photos back](#put-lost-photos-back) after one, whatever the check says.

## First checks

1. The last runs: `select started_at, status, stats, error from kernel.job_runs where job = 'photo-backup' order by id desc limit 5;`
2. `stats` counts files: `copied`, `removed` (old copies deleted), `failed` (not copied or deleted), and the words below. `error` names the step and the code:

| Code | It means |
| --- | --- |
| `missing` | Photos the app uses are gone from Storage, and have a copy. [Put them back](#put-lost-photos-back) |
| `lost` | Photos of the last week are gone and had no copy yet. Nothing can bring them back. Find out why; the check passes once they are a week old |
| `overdue` | Photos over a day old have no copy: more came in than one run copies, or some can't be read. Run it again by hand (below) |
| `stale` | Copies are three days late to be deleted. Run it again by hand until `stale` is 0: members were promised about 15 days |
| `cap_exceeded` | The bucket is full, or a daily limit of the free plan is spent. The first 10 GB are free; see Caps & Alerts in Backblaze |
| `provider_config` | A secret is missing or wrong, the key opens more than one bucket, the bucket is public, or it is not the bucket the copies are in. The function's log line `backup_config` or `b2_refused` says which |
| `not_configured` | Both secrets are gone, and there are copies. Set them again, or [turn it off](#turn-it-off) properly |
| `provider_unavailable`, `timeout`, `network` | Backblaze is down, or some files are too slow. The next run copies what is left |
| `photo_gone` | Storage still lists files that are gone, and the bucket the function uses has no copy of them. First run it by hand until `copied` is 0, and after a restore finish [Put lost photos back](#put-lost-photos-back): until then the list below also holds photos not tried yet. If the bucket was changed, look in the old one, and upload what you find under the same name in the dashboard (Storage). Else nothing can bring them back, and the check fails until they are off the list. See which: `select b.bucket, b.name from media.backups b join storage.objects o on o.bucket_id = b.bucket and o.name = b.name where b.copied_at is null;`. If they don't open in the dashboard (Storage), delete them there |
| `storage` | Supabase Storage could not read or write a file. The next run tries again |
| `more_versions` | A copy had over 100 versions. The next run deletes the rest |

3. No runs: see [cron job failure](job-failure.md), step 3.

To run it now, from the SQL editor: `select media.backup_tick();`. It gives a number. Its answer, up to two minutes later: `select status_code, content from net._http_response where id = <that number>;`. Every step is safe to repeat.

## Put lost photos back

After a photo went missing, and after every restore of the database.

1. If accounts are waiting for their erasure ([purge failure](purge-failure.md)), fix that first: their photos were deleted on purpose.
2. Find out why the photos went, so that they don't go again.
3. Start from the beginning: `update media.backups set checked_at = null;`.
4. `select media.backup_tick(true);`, and read its answer by its number, as above. It looks for the file of every photo that has a copy, and puts back only those that are gone, each checked against its checksum. `checked` counts the files that are there now, `restored` those it put back, and `left` those still to look at.
5. Repeat step 4 until `left` is 0. If `left` stops going down, `failed` and the function's log say why (`copy_damaged`: the copy doesn't match its checksum, and is not used).
6. After a restore of the database, also run `select media.backup_tick();` until the last run ([first checks](#first-checks)) has `"copied":0`, and its `error` is empty or names only `copy:photo_gone` (and `overdue`, the same files). It puts back the photos whose copy is newer than the restored database.

If the whole Supabase project is lost: restore the database to a new project, and check that the buckets are there. Put the new project's address in `apps/mobile/backends.json` on `main`, and its values in the GitHub environment's secrets. Run the `functions` job, then the `cron-secret` job ([Run the steps from GitHub](../deployment.md#run-the-steps-from-github)): without the second, `backup_tick` answers nothing, or calls the lost project. Set the two secrets, with the same Backblaze bucket. Run `analyze media.media; analyze media.backups; analyze storage.objects;`, or the counts can take minutes. Then do the steps above.

After a restore to an earlier day, the database doesn't know of the copies made since that day, so nothing would delete them. Finish the steps above, all six, then [change the bucket](#change-the-bucket).

## Change the bucket

The copies in the old bucket may be the only ones of some photos. Never delete it before step 4.

1. [Put lost photos back](#put-lost-photos-back), all its steps, so that every photo is in Storage.
2. Make the new bucket and key, and set both secrets ([turn it on](#turn-it-on), steps 3 to 5).
3. `delete from media.backups;`, then run it by hand until a run copies nothing and says `"failed":0,"overdue":0` (for `photo_gone`, see [first checks](#first-checks)).
4. In Backblaze, check that the new bucket holds as many files as `select count(*) from media.backups where copied_at is not null;`. Then delete the old bucket's files, the bucket and its key.

A database restored to a day before the change names the old bucket, and every run answers `provider_config`. Then: `update media.backups set store = '<the new bucket's id>', checked_at = null;`, and put lost photos back.

## Turn it on

Per hosted project, each with its own bucket and key. Values go only where this list says, never in chat, the repo or a log.

1. Run the `migrate` job and then the `functions` job ([Run the steps from GitHub](../deployment.md#run-the-steps-from-github)).
2. At Backblaze, make an account with B2 (the first 10 GB are free, and the sign-up page asks for no card). Pick a US region: it can't be changed later. Turn on two-step sign-in.
3. Make a bucket: **Private**, default encryption on, Object Lock off (a locked copy could not be deleted when a member leaves). In its lifecycle settings, keep all versions, the default.
4. Under Application Keys, add a key. Allow access to **that bucket only**, type Read and Write, no name prefix and no duration. The key is shown once.
5. In the Supabase dashboard, Edge Functions, Secrets: `KV_BACKUP_B2_KEY_ID` (the keyID) and `KV_BACKUP_B2_KEY` (the applicationKey).
6. Run it: `select media.backup_tick();`. The answer should say `"off":false` and `"failed":0`. `provider_config` means step 3, 4 or 5 went another way.
7. Try a restore, once per project, with a test photo of your own: after a run has copied it, delete the file in the dashboard (Storage), then [put it back](#put-lost-photos-back) and look at it in the app.

Before launch, the [privacy policy](../legal/privacy-policy.md) must name Backblaze and say how long copies last. The draft does.

## Turn it off

Taking the secrets away while there are copies fails the check, because nothing would delete them when a member leaves. In this order: delete the bucket's files, the bucket and the key at Backblaze, unset both secrets, then `delete from media.backups;`.
