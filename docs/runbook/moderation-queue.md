# Moderation queue too old

Check `moderation_cases`. Owner: Logan. Level: ticket. Warn when a case has been open 12 hours, fail at 24 hours (the goal: every report resolved within 24 hours).

## What it means

A report, a word-filter hold or a screening flag opens a case in `moderation.cases`. The check reports the age of the oldest open case and how many are past 12 hours. Old cases mean reported content stays up, or held posts wait, longer than the community was promised.

## First checks

1. In the app: Moderation, Queue (oldest first, with how long each has waited). Group cases are in each group's own queue.
2. From the SQL editor: `select case_id, subject_type, scope_kind, opened_at from moderation.cases where state = 'open' and not robot order by opened_at limit 20;`
3. Is anyone on duty? `select account_id, role from identity.roles;`

## Fix

- Work the queue: see [moderation duty](moderation-duty.md).
- Too many cases for one person: name another moderator (Admin screen, "Moderators and admins"; `api.set_role`).
- A wave of reports about one member: suspend them from one of the cases, then dismiss or resolve the rest.
