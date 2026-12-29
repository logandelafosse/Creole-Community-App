# News and library

News shows the headlines of Jou Jòrdi, an outside publication. The library lists books, videos, music and lessons about Louisiana's languages. Both lead out to the site that made the thing.

## What people can do

- Read headlines, newest first, in all sections or in one.
- Open a story: its photo, teaser, author and date, with likes and comments below.
- Open the full article in the browser with Read article.
- Subscribe to the publication, when a link for it is set.
- Search the library, and narrow it by language and by type.
- Open a resource, and open its link in the browser.
- Go straight to the lessons with Learn a language, and choose a language there.

## What has to stay true

- The app never stores or shows an article's full text. It shows the headline and teaser, and sends the reader to the source.
- Each article has one post, by the publication's page. Reading the feed again adds no second one, and a corrected headline changes the same post.
- A story follows the rules for posts. One that a moderator hides leaves News and Home together.
- The publication's page can't be muted.
- Links open in the browser, never inside the app. When one can't open, the screen says so.
- Headlines, section names, titles and descriptions show as their owner wrote them. The app never translates or corrects them.
- Loading the library again updates what is there and adds no copies.
- An empty result says what is empty. In the library, one tap goes back to everything.
- Only members who are past the sign-up steps can read either one.

## Drive it

A new local database has no articles and no resources, so fill it first, from the repo root:

- Library: `SUPABASE_LOCAL_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres node scripts/db/import-library.mjs --env local`.
- News: `sql "select * from sources.ingest_articles('jou_jordi', '[{\"external_id\": \"test-1\", \"headline\": \"Test story one\", \"teaser\": \"A short teaser.\", \"url\": \"https://example.com/one\", \"section\": \"news\", \"language\": \"en\"}]')"`. It answers with 1 under `ingested`.

1. `ann open /news`. The newest story is on top as "Top story". A section with nothing in it says "No articles in this section yet".
2. `ann tap "#news-lead"` opens the story. `ann fill "Add a comment" "Good read"` and `ann tap "button:Send"`: the comment shows. `ben open /home` has the story with 1 comment.
3. `ben open /library`, then `ben fill "Search the library" gumbo`. Only what matches stays. `ben tap "#resource-row"` opens it, and `ben back` returns to the same search.
4. `ben fill "Search the library" zzz` says that nothing matches. `ben tap "button:Clear search"` brings everything back.
5. `ben tap "#library-learn"` opens the lessons. `ben tap "radio:Louisiana French"` leaves only those in that language, or says that there are none yet.

## Gotchas

- `ann tap "button:Read article"` and `ben tap "button:Open resource"` open another browser tab, so the printed screen stays the same.
- The local app reads no real feed: Jou Jòrdi's feeds are listed, all paused. Don't expect new stories by themselves.
- Pictures come from other sites. Where the network doesn't allow them, a resource shows an icon instead.
- Subscribe is missing until `sources.subscribe_url` is set in `kernel.config`.
- A new story is at the top of Home, whatever date it carries. News sorts by the story's own date. Home shows only a few stories a day in Everyone (`feed.source_daily_cap`), and News shows them all.
- The search waits a moment after the last letter.
