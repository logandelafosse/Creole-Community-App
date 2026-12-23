# Feedback not sent

Check `feedback_unsent`. Owner: Logan. Level: ticket. Warn when an item has waited 10 minutes, fail at 1 hour.

This is a short page for the check; the full feedback runbook (resending by hand, rotating the GitHub App key, turning the flow off, screenshot links and contact addresses, copying a bug to the public repo) comes with FB14.

## What it means

A member or a visitor sent a problem or an idea. The `send-feedback` function admitted it (a row in `feedback.submissions`, state `pending`, with its reference) but has not filed it as an issue in the private repo. The check reports the age of the oldest pending item and how many are past 10 minutes. An item stays pending when the GitHub call failed or timed out; the app sends it again only when the member presses Send.

## First checks

1. From the SQL editor: `select reference, kind, attempts, created_at from feedback.submissions where state = 'pending' order by created_at limit 20;` Many attempts on one item points at GitHub; many items at once points at the function or its secrets.
2. The function's logs in the Supabase dashboard (Edge Functions, `send-feedback`): look for the GitHub status codes.
3. Is feedback on? `select key, value from kernel.config where key in ('feedback.enabled', 'feedback.visitor_enabled');`

## Fix

- GitHub refused the call (401 or 403): the App key or its install has changed; replace the function's secret (the steps come with FB14; [rotating secrets](rotate-secrets.md) shows how function secrets are set).
- GitHub was down or slow: nothing to do; the member's next send files it, with the same reference.
- To stop new items while you fix it: `update kernel.config set value = 'false' where key = 'feedback.enabled';` The app then says feedback is not available. Set it back to `true` after.

Old items are cleaned up each day by `kv-feedback-prune` (`job_feedback_prune`, see [cron job failure](job-failure.md)): reply addresses after `feedback.reply_email_keep_days` (90), IP hashes after 2 days, screenshot lists after `feedback.screenshot_keep_days` (180), and the rows after `feedback.keep_days` (365).
