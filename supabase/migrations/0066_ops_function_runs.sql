-- 0066 ops: send-push and the screening sweep record their runs (monitoring plan v2, M3;
-- section 3.6).
--
-- Both functions now write a kernel.job_runs row per run, through api.job_start and
-- api.job_finish, as dispatch-events does: `send-push` for every call (the cron tick
-- each minute and the dispatcher's call after a delivery), `screening-sweep` for each
-- sweep (every 15 minutes; also when screening is off, so a quiet sweep still shows it
-- ran). A run that ends on an outage is `failed` with the code that stopped it. Their
-- expectation rows (0062) were declared unwatched; they are checked from here on, with
-- the plan's thresholds:
--   send-push        5 min without a run warns, 10 fails; 3 failed runs in a row fail
--                    (page, like the dispatcher: pushes are the app's main way back in)
--   screening-sweep  35 min without a run warns (two missed sweeps), 50 fails (three);
--                    3 failed sweeps in a row fail (about 30 minutes of provider
--                    outage); ticket. The odd minutes keep a late start from flickering
--                    at a 15-minute boundary.
-- created_at is reset so a project that had 0062 for a while gets a fresh never-ran grace.

update ops.expectations
set watched = true, warn_after = '5 minutes', fail_after = '10 minutes', fail_count = 3,
    level = 'page', created_at = now()
where key = 'job_send_push';

update ops.expectations
set watched = true, warn_after = '35 minutes', fail_after = '50 minutes', fail_count = 3,
    level = 'ticket', created_at = now()
where key = 'job_screening_sweep';
