# News and library

News shows the headlines of Jou Jòrdi, an outside publication. The library lists books, podcasts, videos, music and lessons about Louisiana's languages. Both lead to the site that made the thing.

## What people can do

- Read headlines, newest first, in all sections or in one.
- Open a story: its photo, teaser, author and date, with likes and comments below.
- Read the full article on the publication's own page. On a phone, a tap on the story's card opens it inside the app, with likes and comments around it. On the web, Read article opens it in a new tab.
- Read a story in another of its languages, with the chips on the story (Kouri-Vini, then English).
- Subscribe to the publication, when a link for it is set.
- Search the library, and narrow it by language and by type.
- Open a resource, and open its link in the browser.
- Play a YouTube video or playlist on its resource's screen, and open it on YouTube instead.
- Play the newest episode of a Spotify podcast on its resource's screen, and open the show on Spotify instead.
- Go straight to the lessons with Learn a language, and choose a language there.

## What has to stay true

- The app never stores or shows an article's full text. It shows the headline and teaser, then the source's own live page.
- Each article has one post, by the publication's page. Reading the feed again adds no second one, and a corrected headline changes the same post.
- A story follows the rules for posts. One that a moderator hides leaves News and Home together.
- The publication's page can't be muted.
- Only an article's own page, YouTube's player and Spotify's player open inside the app. The page opens only from a tap on its card or Read article, never from a notification or a link. The player loads only from a press on play. Every other link opens in the browser. When something can't open, the screen says so.
- A story that the publication took down keeps its post and comments, says so, and has no Read article.
- Headlines, section names, titles and descriptions show as their owner wrote them. The app never translates or corrects them.
- A story shows in the app's language when the publication prints it in that one, else in English, else in the one it has. News, Home and the opened story choose alike, and Read article opens that language's page.
- In News, a label names the story's language only when it isn't the app's. The section chips have the publication's own names in the app's language, else in English. Only All is the app's word.
- Loading the library again updates what is there and adds no copies.
- An empty result says what is empty. In the library, one tap goes back to everything.
- Only members who are past the sign-up steps can read either one.

## Drive it

A new local database has no articles and no resources, so fill it first, from the repo root:

- Library: `SUPABASE_LOCAL_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres node scripts/db/import-library.mjs --env local`.
- News, three stories: "one" in English and Kouri-Vini, "two" in English, "three" in Kouri-Vini. All of their text is English that says which it is. It switches the feeds on only while it runs, so that nothing is read from the real site:

  ```sh
  npm run member -- sql "update sources.feed_state set backfilled_at = now(); select sources.switch_feed(feed_id, 'active') from sources.feeds where source_key = 'jou_jordi' and section_code = 'news'; select f.language, s.ingested, s.updated from sources.feeds f cross join lateral api.sync_feed(f.feed_id, (select jsonb_agg(jsonb_build_object('external_id', x.lang || x.slug, 'slug', x.slug, 'headline', 'Test story ' || x.slug || ' in ' || x.lang, 'teaser', 'A short teaser.', 'url', 'https://example.com/' || x.lang || '/' || x.slug, 'published_at', now() - x.days * interval '1 day')) from (values ('en', 'one', 0), ('lou', 'one', 0), ('en', 'two', 1), ('lou', 'three', 2)) x (lang, slug, days) where x.lang = f.language)) s where f.source_key = 'jou_jordi' and f.section_code = 'news'; select sources.switch_feed(feed_id, 'paused') from sources.feeds where source_key = 'jou_jordi' and section_code = 'news'"
  ```

1. `ann open /news`. "Test story one in en" is on top as "Top story", and only "Test story three in lou" has a language label, Kouri-Vini. Only a section with a story in it is offered.
2. `ann tap "#news-lead"` opens the story. `ann fill "Add a comment" "Good read"` and `ann tap "button:Send"`: the comment shows. `ben open /home` has the story with 1 comment.
3. `ann open /settings`, `ann tap "radio:Kouri-Vini"`, `ann open /news`. Now "Test story one in lou" is on top without a label, "Test story two in en" has the label English, and the section's chip has its Kouri-Vini name. `ann tap "#news-lead"`: the story opens in Kouri-Vini too. `ann tap "radio:English@2"` changes its headline to "Test story one in en", and the app stays in Kouri-Vini. `ann open /settings` and `ann tap "radio:English@1"` go back.
4. `ben open /library`, then `ben fill "Search the library" gumbo`. Only what matches stays. `ben tap "#resource-row"` opens it, and `ben back` returns to the same search.
5. `ben tap "radio:Podcasts"` leaves only podcasts, each with headphones. `ben tap "radio:All types"` brings the rest back.
6. `ben fill "Search the library" zzz` says that nothing matches. `ben tap "button:Clear search"` brings everything back.
7. `ben tap "#library-learn"` opens the lessons. `ben tap "radio:Louisiana French"` leaves only those in that language, or says that there are none yet.

## Gotchas

- `ann tap "button:Read article"` and `ben tap "button:Open resource"` open another browser tab, so the printed screen stays the same.
- The local app reads no real feed: Jou Jòrdi's feeds are listed, all paused. Don't expect new stories by themselves.
- `ben tap "#resource-play"` puts YouTube's player in place of the picture. Where the network doesn't allow YouTube, its frame stays empty. Seven of the library's videos can't play outside YouTube (checked 2026-12-30): there the player says so, and Open on YouTube still works.
- Pictures come from other sites. Where the network doesn't allow them, a resource shows an icon instead.
- Subscribe is missing until `sources.subscribe_url` is set in `kernel.config`.
- A new story is at the top of Home, whatever date it carries. News sorts by the story's own date. Home shows only a few stories a day in Everyone (`feed.source_daily_cap`), and News shows them all.
- The search waits a moment after the last letter.
