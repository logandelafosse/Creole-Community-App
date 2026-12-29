# News feeds: switch on or off, check, add a publisher

Owner: Logan. Each row of `sources.feeds` is one feed: one section of a publisher in one language. A feed is `paused` or `active`. New ones start paused, and Jou Jòrdi's 16 feeds do too. The statements below are for the SQL editor or the connector, one at a time ([hosted jobs](../agents/hosted-jobs.md), rules 2 and 4). They name a feed by the last part of its address, such as `lapolitik-kr`.

## Read the feeds' state

```sql
select f.feed_url, f.state, st.active_since, st.last_run_at, st.last_ok_at, st.last_error, st.failures, st.last_item_count, st.backfilled_at
from sources.feeds f join sources.feed_state st using (feed_id)
order by f.source_key, f."position";
```

- `active_since`: when it was last switched on (for one that never was, when it was added). Until its first good read after that, the health check counts from here.
- `last_run_at`: when it was last asked for. `last_ok_at`: its last good read, "not modified" included.
- `failures`: failed runs in a row. After the first, it is tried again an hour later; after more, every two hours (`sources.feed_backoff_max_minutes`).
- `backfilled_at`: its first good read, which put its stories in the News tab and none in a timeline. Empty: the next read is still that first load, up to six pages, which can take two minutes. It stays empty for a feed with no story to store: then `last_ok_at` is set and `last_item_count` is 0.
- The health check reads the publisher's row in `sources.sync_state`: see [sync or import failure](sync-failure.md).

## Switch a feed on

Before the first one on a project, check two things:

1. The `sync-sources` function on the project can read feeds: the `functions` [hosted job](../agents/hosted-jobs.md) has run since the change that taught it to (`feed_id` in `supabase/functions/sync-sources/`) reached `main`. An older one refuses the call, and nothing is recorded but `last_run_at`.
2. The health check looks at it: `select watched from ops.expectations where key = 'sync_sources';` says `true`. If not, `update ops.expectations set watched = true where key = 'sync_sources';`

Then, one feed at a time:

```sql
select sources.switch_feed(feed_id, 'active') from sources.feeds where feed_url like '%/lapolitik-kr?%';
```

It is read within a minute or two; then hourly. Switch a section's Kouri-Vini feed (`-kr`) on first and its English one (`-en`) once the first has loaded: a story stays in the language it was first seen in for app versions that show only one. `sync_sources` warns until each active feed has had a good read, and fails if one has had none 6 hours after it was switched on.

Wait until a feed has loaded before you switch on the next one: `backfilled_at` is set, or, for an empty feed, `last_ok_at` is set and `last_item_count` is 0. A first load can hold its call open for about two minutes, and pg_net, which sends the calls of every scheduled job, may finish one batch of calls before it starts the next. We don't know yet whether it does so on the hosted projects, so look during the first load: do the jobs that run each minute keep their pace?

```sql
select job, status, started_at from kernel.job_runs where started_at > now() - interval '10 minutes' order by started_at;
```

A gap of a minute or more in `dispatch-events` or `send-push` while the feed loads means that the load holds them up. Switch on the other feeds at a quiet hour then, still one at a time.

If the source still has a `feed_url` in its config (`sources.sources`), take that out first: it stores nothing once a feed is on, but its runs would write over the health row.

`kv:has_old_articles` means that the source has articles from that older path. It refuses every feed until those articles and their posts are removed, because the feeds would list the same stories again. Dev has none (Jou Jòrdi's old address was only a placeholder). To see how many there are:

```sql
select source_key, count(*) from sources.articles where pair_key is null group by source_key;
```

## Switch a feed off

```sql
select sources.switch_feed(feed_id, 'paused') from sources.feeds where feed_url like '%/lapolitik-kr?%';
```

Its stories stay, and its errors no longer count. With every feed of a publisher off, `sync_sources` warns: nothing is broken, and no news is coming in either.

## Read a feed now

First wait until its last run has ended: `last_ok_at` or `last_error` is set, and `last_run_at` is at least three minutes ago. If both are still empty by then, the function never answered: see [sync or import failure](sync-failure.md#first-checks), step 4. A feed switched off while it is being read has that read refused, and one switched on again is asked for a second time beside it. Then switch it off and on again. That also starts its time without a good read afresh, so don't do it to quiet the health check. Both languages of a story are matched, so nothing is posted twice.

## A feed's address changed

In a migration, call `sources.register_feed` with the new address and every other argument as it is. One left out goes back to its default: the podcast would be announced, and Jou Jòrdi's feeds would lose their adapter. This call copies them from the feed's own row:

```sql
select sources.register_feed(source_key, 'https://<new address>', language, section_code, section_name, adapter, announce, "position", interval_minutes)
from sources.feeds where feed_url like '%/lapolitik-kr?%';
```

It keeps the state, and the next good read announces nothing. Then [read it now](#read-a-feed-now), so that an old error doesn't make it wait. Never delete a feed: its stories need it.

## Add another publisher

In a migration, as `0163_feed_schedule.sql` does for Jou Jòrdi:

1. `sources.register_source('<key>', actors.upsert_organization('<key>', '<key>', '<name>', organization_type => 'media'), 'rss', '{"content_language": "en"}')` makes its page and its source. Leave `feed_url` out of the config.
2. `sources.register_feed('<key>', '<https address>', '<language>', '<section code>', '<section name>')` for each feed. The section name is the publisher's own word, copied from its site. The adapter `rss` fits any RSS 2.0 feed ([Source sync](../agents/functions.md#source-sync-sync-sources)). Leave the interval at 60 minutes or less: the health check expects an hourly read of every feed.
3. Once it is applied, [switch the feeds on](#switch-a-feed-on) one by one.

## Withdraw a story that is gone from the site

A story that two reads in a row lack is withdrawn by itself, but not when it is a feed's only or oldest one, since the newest page of a feed may leave out old items. To take that one out by hand, find it, then withdraw it:

```sql
select article_id, url from sources.articles where url like '%/<last part of its link>';
```

```sql
select sources.withdraw_story('<article_id>');
```

Its post leaves the timelines and the News tab. Its comments stay. If the item is still in the feed, the next read that isn't "not modified" brings it back.
