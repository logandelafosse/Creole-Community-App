// Checks the limits that count writes, the claims of feed and events runs, and that two feeds
// bringing one new story at once make one, with real parallel connections, which one pgTAP session
// can't show. It commits, so it only runs on a throwaway local database; scripts/db/test-local.sh
// runs it after pgTAP.
//   node scripts/db/test-parallel.mjs <local database url>
import pg from 'pg';
import { isLocalUrl } from '../../tools/db/migrate-lib.mjs';
import { pgConfig } from '../../tools/db/pg-lib.mjs';

const url = process.argv[2];
if (!url || !isLocalUrl(url)) {
  console.error('Usage: node scripts/db/test-parallel.mjs <local database url>');
  process.exit(1);
}
const PARALLEL = 12;
const HOLD_MS = 100;

const connect = async () => {
  const client = new pg.Client(pgConfig(url));
  await client.connect();
  return client;
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const own = await connect();
const clients = await Promise.all(Array.from({ length: PARALLEL }, connect));

/** One transaction as a member; it stays open a moment so that the others overlap it. */
async function asMember(client, account, sql, args) {
  try {
    await client.query('begin');
    await client.query('select tests.set_member($1)', [account]);
    const { rows } = await client.query(sql, args);
    await wait(HOLD_MS);
    await client.query('commit');
    return rows[0].answer;
  } catch (e) {
    await client.query('rollback');
    return e.message;
  }
}

/** The same call on every connection at once: how often each answer came back. */
async function together(account, sql, args) {
  const answers = await Promise.all(clients.map((client) => asMember(client, account, sql, args)));
  return answers.reduce((n, a) => ({ ...n, [a]: (n[a] ?? 0) + 1 }), {});
}

let failed = false;
function expect(what, got, want) {
  const sorted = (o) => JSON.stringify(Object.entries(o).sort());
  if (sorted(got) === sorted(want)) return;
  console.error(`${what}: expected ${sorted(want)}, got ${sorted(got)}`);
  failed = true;
}
const one = async (sql, args) => (await own.query(sql, args)).rows[0];

try {
  const { tries } = await one(
    "select kernel.config_int('identity.invite_attempts_per_hour', 10) as tries",
  );
  await own.query(
    `update kernel.config set value = '{"count": 3, "period_seconds": 86400}'
     where key in ('moderation.limit_post_new', 'moderation.limit_comment_new')`,
  );

  const { member } = await one('select tests.make_member() as member');
  const admit = 'select coalesce(g.reason_code, g.decision) as answer from moderation.admit($1) g';
  expect('the first writes of the day, sent together', await together(member, admit, ['post']), {
    allow: 3,
    rate_limited: PARALLEL - 3,
  });
  await asMember(own, member, admit, ['comment']);
  expect('writes sent together after one', await together(member, admit, ['comment']), {
    allow: 2,
    rate_limited: PARALLEL - 2,
  });
  const { counted } = await one(
    `select jsonb_object_agg(action_kind, count) as counted
     from moderation.rate_counters where account_id = $1`,
    [member],
  );
  expect('writes counted', counted, { post: 3, comment: 3 });

  const joining = async () => {
    const { account } = await one('select tests.make_account() as account');
    await own.query("select identity.advance($1, 'age_adult')", [account]);
    return account;
  };
  const redeem = 'select coalesce(state, error) as answer from api.redeem_invite($1)';
  expect(
    'wrong invite codes sent together',
    await together(await joining(), redeem, ['AAAAA-AAAAA']),
    { invite_invalid: tries, rate_limited: PARALLEL - tries },
  );
  await own.query(
    "insert into identity.invite_codes (code_hash, max_uses) values (identity.invite_hash('BBBBB-BBBBB'), 5)",
  );
  expect(
    'one account sends a good code twelve times',
    await together(await joining(), redeem, ['BBBBB-BBBBB']),
    { pending_rules: 1, 'kv:invalid_transition': PARALLEL - 1 },
  );

  // Before the sources below, which leave a feed of their own on.
  await own.query("select sources.switch_feed(feed_id, 'active') from sources.feeds");
  const claim = `select coalesce(string_agg(request ->> 'feed_url', ' '), 'none') as answer
    from sources.claim_feeds(100)`;
  const { feeds } = await one(
    "select string_agg(feed_url, ' ' order by position) as feeds from sources.feeds",
  );
  const claims = await Promise.all(
    clients.map(async (client) => {
      await client.query('begin');
      const { rows } = await client.query(claim);
      await wait(HOLD_MS);
      await client.query('commit');
      return rows[0].answer.split(' ').filter((url) => url !== 'none');
    }),
  );
  expect(
    'feeds claimed by ticks that overlap',
    Object.fromEntries(
      claims.flat().map((url, i, all) => [url, all.filter((u) => u === url).length]),
    ),
    Object.fromEntries(feeds.split(' ').map((url) => [url, 1])),
  );

  // Ticks that overlap ask for a calendar once, and don't wait for a source's row to do so.
  await own.query(
    `update sources.sources set config = config || '{"events_url": "https://example.com/e.ics"}'
     where source_key = 'jou_jordi'`,
  );
  const calendars = await Promise.all(
    clients.map(async (client) => {
      await client.query('begin');
      const { rowCount } = await client.query('select sources.claim_events()');
      await wait(HOLD_MS);
      await client.query('commit');
      return rowCount;
    }),
  );
  expect(
    'events runs claimed by ticks that overlap',
    calendars.sort(),
    calendars.map((_, i) => (i === PARALLEL - 1 ? 1 : 0)),
  );
  await own.query(
    "update sources.sync_state set events_run_at = null where source_key = 'jou_jordi'",
  );
  await own.query('begin');
  await own.query(
    "update sources.sync_state set last_run_at = now() where source_key = 'jou_jordi'",
  );
  await clients[0].query("set lock_timeout = '1s'");
  const { rowCount: heldBack } = await clients[0].query('select sources.claim_events()');
  await own.query('rollback');
  expect('an events run while a feed holds the row', { heldBack }, { heldBack: 0 });
  await clients[0].query('reset lock_timeout');

  /** One transaction, open for `hold` milliseconds. */
  const asServer = async (client, sql, key, hold) => {
    await client.query('begin');
    try {
      const { rows } = await client.query(sql, [key]);
      await wait(hold);
      await client.query('commit');
      return rows[0].answer;
    } catch (e) {
      await client.query('rollback');
      return e.message;
    }
  };

  // Two languages of a new story, read at the same moment: one story, one post.
  await own.query(
    `select sources.register_source('twins', actors.upsert_organization('twins', 'twins', 'twins',
       organization_type => 'media'), 'rss', '{"content_language": "en"}')`,
  );
  await own.query(
    `select sources.switch_feed(sources.register_feed('twins', 'https://example.com/twins-' || l,
       l, 'news', 'Name'), 'active') from unnest(array['en', 'fr']) l`,
  );
  const read = (language) => `select row(s.ingested, s.updated, s.skipped)::text as answer
    from sources.feeds f, api.sync_feed(f.feed_id, jsonb_build_array(jsonb_build_object(
      'external_id', '${language}:' || $1, 'slug', $1, 'headline', $1,
      'url', 'https://example.com/${language}/' || $1, 'published_at', now()))) s
    where f.source_key = 'twins' and f.language = '${language}'`;
  for (let round = 1; round <= 5; round++) {
    const slug = `story-${round}`;
    const answers = await Promise.all(
      ['en', 'fr'].map((l, i) => asServer(clients[i], read(l), slug, HOLD_MS)),
    );
    expect(`two feeds bring one new story at once, round ${round}`, { ...answers.sort() }, [
      '(0,1,0)',
      '(1,0,0)',
    ]);
    const made = await one(
      `select count(distinct a.article_id)::int as stories, count(distinct p.post_id)::int as posts,
         count(distinct v.language)::int as versions
       from sources.articles a
       left join sources.article_versions v using (article_id)
       left join content.posts p on p.subject_type = 'article' and p.subject_id = a.article_id
       where a.source_key = 'twins' and a.pair_key = 'news/' || $1`,
      [slug],
    );
    expect(`what they made, round ${round}`, made, { stories: 1, posts: 1, versions: 2 });
  }
} finally {
  await Promise.all([own, ...clients].map((c) => c.end()));
}
if (failed) process.exit(1);
console.log('Parallel limit checks passed.');
