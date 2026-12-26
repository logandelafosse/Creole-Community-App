// Checks the limits that count writes with real parallel connections, which one
// pgTAP session can't show. It commits, so it only runs on a throwaway local
// database; scripts/db/test-local.sh runs it after pgTAP.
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
} finally {
  await Promise.all([own, ...clients].map((c) => c.end()));
}
if (failed) process.exit(1);
console.log('Parallel limit checks passed.');
