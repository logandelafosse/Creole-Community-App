import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { isListed, type Metric, type Story } from '../_shared/sentry.ts';
import {
  handle,
  parse,
  type RobotAdapter,
  type Robots,
  type SignedIn,
  STANDING_POST,
} from './handler.ts';

const robot = (job: string) => ({ account_id: `${job}-account`, actor_id: `${job}-actor` });
const ROBOTS: Robots = {
  enabled: true,
  robots: { writer: robot('writer'), reader: robot('reader'), keeper: robot('keeper') },
  group_id: 'group',
  post_id: 'post',
  home_has_posts: true,
};

const QUICK: Story[] = ['sign_in', 'home', 'block'];
const WRITING: Story[] = ['sign_in', 'post', 'photo', 'comment', 'message'];
const TOGETHER: Story[] = ['going', 'report', 'join_group'];

const never = <T>() => new Promise<Result<T>>(() => {});

interface World {
  told?: Result<Robots>[];
  /** Replaces one call of one robot. */
  reader?: Partial<SignedIn>;
  writer?: Partial<SignedIn>;
  keeper?: Partial<SignedIn>;
  adapter?: Partial<RobotAdapter>;
  /** What a block fails to hide. */
  leaks?: ('post' | 'profile')[];
}

/** Two robots and a block that works, unless the test says otherwise. */
function setup(world: World = {}) {
  const calls: string[] = [];
  const runs: string[] = [];
  const metrics: Metric[] = [];
  const leakStats: Record<string, number>[] = [];
  let blocked = false;
  const there = new Set(['post']);
  let time = 0;
  const jobs: string[] = [];
  const broke: string[] = [];
  const threw: unknown[] = [];
  const told = world.told ?? [ok(ROBOTS)];

  const member = (name: 'reader' | 'writer' | 'keeper'): SignedIn => ({
    gate: () => Promise.resolve(ok(null)),
    home: () => Promise.resolve(ok(12)),
    seesProfile: () => Promise.resolve(ok(!blocked || (world.leaks?.includes('profile') ?? false))),
    seesPost: (post) =>
      Promise.resolve(
        ok(there.has(post) && (!blocked || (world.leaks?.includes('post') ?? false))),
      ),
    block: (actor) => {
      calls.push(`${name} blocks ${actor}`);
      blocked = true;
      return Promise.resolve(ok(null));
    },
    unblock: (actor) => {
      calls.push(`${name} unblocks ${actor}`);
      blocked = false;
      return Promise.resolve(ok(null));
    },
    post: (as, group, text, photo) => {
      calls.push(`${name} posts as ${as} in ${group}: ${text}${photo ? ` (${photo})` : ''}`);
      there.add('new-post');
      return Promise.resolve(ok('new-post'));
    },
    deletePost: (post) => {
      calls.push(`${name} deletes ${post}`);
      there.delete(post);
      return Promise.resolve(ok(null));
    },
    sendPhoto: () => Promise.resolve(ok('photo')),
    opensPhoto: (owner, photo) =>
      Promise.resolve(ok(owner === 'writer-account' && photo === 'photo')),
    comment: (as, post) => {
      calls.push(`${name} comments as ${as} on ${post}`);
      there.add('comment');
      return Promise.resolve(ok('comment'));
    },
    seesComment: (_post, comment) => Promise.resolve(ok(there.has(comment))),
    deleteComment: (comment) => {
      calls.push(`${name} deletes ${comment}`);
      there.delete(comment);
      return Promise.resolve(ok(null));
    },
    openTalk: (actor) => Promise.resolve(ok(`talk with ${actor}`)),
    say: (talk) => {
      calls.push(`${name} writes in ${talk}`);
      there.add('message');
      return Promise.resolve(ok('message'));
    },
    hears: (_talk, message) => Promise.resolve(ok(there.has(message))),
    makeEvent: (as, group) => {
      calls.push(`${name} makes an event as ${as} in ${group}`);
      return Promise.resolve(ok('event'));
    },
    sayGoing: (event) => {
      calls.push(`${name} goes to ${event}`);
      return Promise.resolve(ok(null));
    },
    countGoing: () => Promise.resolve(ok(calls.includes('reader goes to event') ? 1 : 0)),
    cancelEvent: (event) => {
      calls.push(`${name} cancels ${event}`);
      return Promise.resolve(ok(null));
    },
    report: (post) => {
      calls.push(`${name} reports ${post}`);
      return Promise.resolve(ok(null));
    },
    findCase: (group, post) =>
      Promise.resolve(
        ok(group === 'group' && calls.includes(`reader reports ${post}`) ? 'case' : null),
      ),
    hide: (caseId) => {
      calls.push(`${name} hides what ${caseId} is about`);
      there.delete('new-post');
      return Promise.resolve(ok(null));
    },
    leaveGroup: (group) => {
      calls.push(`${name} leaves ${group}`);
      return Promise.resolve(ok(null));
    },
    askToJoin: (group) => {
      calls.push(`${name} asks to join ${group}`);
      return Promise.resolve(ok('requested'));
    },
    findRequest: (_group, actor) => Promise.resolve(ok(`request of ${actor}`)),
    letIn: (request) => {
      calls.push(`${name} accepts the ${request}`);
      return Promise.resolve(ok(null));
    },
    isMember: () => Promise.resolve(ok(true)),
    signOut: () => {
      calls.push(`${name} leaves`);
      return Promise.resolve();
    },
    ...world[name],
  });
  const adapter: RobotAdapter = {
    storyMs: 40,
    writesMs: 100_000,
    recordMs: 40,
    clock: () => (time += 100),
    robots: () => Promise.resolve((told.length > 1 ? told.shift() : told[0]) ?? err('unknown')),
    makeRobots: () => {
      calls.push('makes robots');
      return Promise.resolve(ok(null));
    },
    signIn: ({ account_id }) =>
      Promise.resolve(ok(member(account_id.replace('-account', '') as 'reader'))),
    tidy: () => {
      calls.push('tidies');
      return Promise.resolve();
    },
    threw: (e) => void threw.push(e),
    startRun: (job) => Promise.resolve(ok(jobs.push(job) - 1)),
    finishRun: (run, code, stats) => {
      if (jobs[run] === 'robot-leak') leakStats.push(stats);
      runs.push(`${jobs[run]}: ${code ?? 'ok'}`);
      return Promise.resolve();
    },
    storyFailed: (story, code) => broke.push(`${story} ${code}`),
    sendMetrics: (sent) => {
      metrics.push(...sent);
      return Promise.resolve(true);
    },
    ...world.adapter,
  };
  const counted = () =>
    metrics
      .filter((m) => m.name === 'story')
      .map(({ words }) => `${words?.story} ${words?.outcome} ${words?.code}`);
  return {
    adapter,
    calls,
    runs,
    broke,
    threw,
    leakStats,
    metrics,
    counted,
    isBlocked: () => blocked,
  };
}

Deno.test('it takes the names of stories, or nothing for the quick three', () => {
  assertEquals([parse(null), parse({})], [ok(QUICK), ok(QUICK)]);
  assertEquals(parse({ stories: ['post', 'home'] }), ok(['post', 'home']));
  const bad = [
    { account: 'x' },
    { stories: ['home'], account: 'x' },
    { stories: [] },
    { stories: 'home' },
    { stories: ['home', 'leak'] },
    { stories: [null] },
    [],
    'x',
  ];
  assertEquals(bad.map(parse), Array(bad.length).fill(err('invalid')));
});

Deno.test('switched off, it does nothing', async () => {
  const { adapter, calls, runs, metrics } = setup({ told: [ok({ enabled: false })] });
  assertEquals(await handle(QUICK, adapter), ok({ enabled: false }));
  assertEquals([calls, runs, metrics], [[], [], []]);
});

Deno.test('three stories that work, each recorded, counted and timed', async () => {
  const t = setup();
  assertEquals(
    await handle(QUICK, t.adapter),
    ok({ enabled: true, stories: { sign_in: 'ok', home: 'ok', block: 'ok' } }),
  );
  assertEquals(t.runs, [
    'robot-sign-in: ok',
    'robot-home: ok',
    'robot-block: ok',
    'robot-leak: ok',
  ]);
  assertEquals(t.counted(), ['sign_in worked none', 'home worked none', 'block worked none']);
  assertEquals(
    t.metrics.filter((m) => m.name === 'story.time').map((m) => [m.words?.story, m.value]),
    [
      ['sign_in', 100],
      ['home', 100],
      ['block', 100],
    ],
  );
  // The list in _shared/sentry.ts lets every one through.
  assertEquals(
    t.metrics.filter((m) => !isListed(m)),
    [],
  );
  assertEquals(t.calls, [
    'reader unblocks writer-actor',
    'reader blocks writer-actor',
    'reader unblocks writer-actor',
    'reader leaves',
    'writer leaves',
  ]);
});

Deno.test('the first run makes the robots, then the post that stays', async () => {
  const t = setup({
    told: [
      ok({ ...ROBOTS, robots: null, group_id: null, post_id: null }),
      ok({ ...ROBOTS, post_id: null }),
    ],
  });
  assertEquals((await handle(QUICK, t.adapter)).ok, true);
  assertEquals(t.calls.slice(0, 3), [
    'makes robots',
    'reader unblocks writer-actor',
    `writer posts as writer-actor in group: ${STANDING_POST}`,
  ]);
  assertEquals(t.runs.at(-1), 'robot-leak: ok');
});

Deno.test('robots that can’t be made or read are a failed run, and no story', async () => {
  const none = ok({ ...ROBOTS, robots: null } as Robots);
  for (const [world, code] of [
    [{ told: [err('forbidden')] }, 'forbidden'],
    [{ told: [none] }, 'robots_missing'],
    [
      { told: [ok({ ...ROBOTS, robots: { writer: robot('writer'), keeper: robot('keeper') } })] },
      'robots_missing',
    ],
    [
      { told: [ok({ ...ROBOTS, robots: { writer: robot('writer'), reader: robot('reader') } })] },
      'robots_missing',
    ],
    [
      { told: [none], adapter: { makeRobots: () => Promise.resolve(err('robots_exist')) } },
      'robots_exist',
    ],
  ] as const) {
    const t = setup(world as unknown as World);
    assertEquals(await handle(QUICK, t.adapter), err(code));
    assertEquals(t.runs, [`robot-sign-in: setup:${code}`]);
    assertEquals(t.metrics, []);
  }
});

Deno.test('a server that gives no answer counts as nobody signing in', async () => {
  for (const code of ['network', 'timeout', 'unknown']) {
    const t = setup({ told: [err(code)] });
    assertEquals(await handle(QUICK, t.adapter), err(code));
    assertEquals(t.counted(), [`sign_in failed ${code}`]);
    assertEquals(t.runs, [`robot-sign-in: setup:${code}`]);
  }
  // So does one that never answers, and a record that can't be written holds up nothing.
  const t = setup({
    adapter: { robots: () => never<Robots>(), startRun: () => never<number>() },
  });
  assertEquals(await handle(QUICK, t.adapter), err('timeout'));
  assertEquals(t.counted(), ['sign_in failed timeout']);
});

Deno.test('a broken sign-in is the only story that fails', async () => {
  const t = setup({ writer: { gate: () => Promise.resolve(err('rules_not_accepted')) } });
  assertEquals(
    await handle(QUICK, t.adapter),
    ok({ enabled: true, stories: { sign_in: 'writer:gate:rules_not_accepted' } }),
  );
  assertEquals(t.runs, ['robot-sign-in: writer:gate:rules_not_accepted']);
  assertEquals(t.counted(), ['sign_in failed rules_not_accepted']);
  // The logs get the step too.
  assertEquals(t.broke, ['sign_in writer:gate:rules_not_accepted']);
  assertEquals(t.calls, ['reader leaves', 'writer leaves']);
});

Deno.test('a broken Home is named, and the block is still tried', async () => {
  const t = setup({ reader: { home: () => Promise.resolve(err('forbidden')) } });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(0, 3), [
    'robot-sign-in: ok',
    'robot-home: load:forbidden',
    'robot-block: ok',
  ]);
  assertEquals(t.counted()[1], 'home failed forbidden');
});

Deno.test('an empty Home fails only when a member has posted', async () => {
  const empty = { home: () => Promise.resolve(ok(0)) };
  const t = setup({ reader: empty });
  await handle(QUICK, t.adapter);
  assertEquals(t.counted()[1], 'home failed empty');
  const quiet = setup({
    reader: empty,
    told: [ok({ ...ROBOTS, home_has_posts: false } as Robots)],
  });
  await handle(QUICK, quiet.adapter);
  assertEquals(quiet.counted()[1], 'home worked none');
});

Deno.test('no answer in time is a failure, and the rest goes on', async () => {
  const t = setup({ reader: { home: () => never<number>() } });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs[1], 'robot-home: timeout');
  assertEquals(t.runs[2], 'robot-block: ok');
});

Deno.test('what a block doesn’t hide is a leak, with an alert of its own', async () => {
  const t = setup({ leaks: ['post'] });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: check:leak', 'robot-leak: still_seen:post']);
  assertEquals(t.counted()[2], 'block failed leak');
  assertEquals(t.isBlocked(), false);
});

Deno.test('a block another run undid is put back, and is no leak', async () => {
  let looks = 0;
  const t = setup({
    // The third look at the post is the first one after the block.
    reader: { seesPost: () => Promise.resolve(ok([true, true, false][looks++] ?? false)) },
  });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: ok', 'robot-leak: ok']);
  assertEquals(t.calls.filter((c) => c.includes(' blocks ')).length, 2);
  assertEquals(t.leakStats, [{ seen: 0, retried: 1 }]);
});

Deno.test('what one view saw is a leak, even when another gives no answer', async () => {
  let looks = 0;
  const t = setup({
    leaks: ['post'],
    writer: { seesProfile: () => Promise.resolve(looks++ === 0 ? ok(true) : err('network')) },
  });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: check:leak', 'robot-leak: still_seen:post']);
  // Nor does a second look that gets no answer take back what the first one saw.
  let posts = 0;
  const again = setup({
    reader: {
      seesPost: () => Promise.resolve(++posts < 3 ? ok(true) : err('network')),
    },
  });
  await handle(QUICK, again.adapter);
  assertEquals(again.runs.slice(2), ['robot-block: check:leak', 'robot-leak: still_seen:post']);
  assertEquals(again.leakStats, [{ seen: 1, retried: 1 }]);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.test('a leak seen before time ran out is still told, and its block undone', async () => {
  let blocks = 0;
  let blocked = false;
  const t = setup({
    leaks: ['post'],
    reader: {
      block: async () => {
        if (++blocks === 2) await wait(60);
        blocked = true;
        return ok(null);
      },
      unblock: () => {
        blocked = false;
        return Promise.resolve(ok(null));
      },
    },
  });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs[2], 'robot-block: timeout');
  assertEquals(t.runs[3]?.startsWith('robot-leak: still_seen:'), true);
  await wait(60);
  assertEquals([blocks, blocked], [2, false]);
  // Nor is a second block begun once time is up.
  let posts = 0;
  const slow = setup({
    leaks: ['post'],
    reader: {
      seesPost: async () => {
        if (++posts === 2) await wait(60);
        return ok(true);
      },
    },
  });
  await handle(QUICK, slow.adapter);
  assertEquals(slow.runs.slice(2), ['robot-block: timeout']);
  await wait(60);
  assertEquals(slow.calls.filter((c) => c.includes(' blocks ')).length, 1);
});

Deno.test('what shows because the block was undone meanwhile is no leak', async () => {
  let looks = 0;
  let undone = false;
  const t = setup({
    reader: {
      seesPost: async () => {
        if (++looks === 1) return ok(true);
        while (!undone) await wait(5);
        return ok(true);
      },
    },
  });
  const { signIn } = t.adapter;
  t.adapter.signIn = async (who) => {
    const member = await signIn(who);
    if (!member.ok) return member;
    const { unblock } = member.value;
    let times = 0;
    member.value.unblock = async (actor) => {
      const done = await unblock(actor);
      if (++times === 2) {
        undone = true;
        await wait(20);
      }
      return done;
    };
    return member;
  };
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: timeout']);
});

Deno.test('a robot whose way in hangs is signed out', async () => {
  const t = setup({ reader: { gate: () => never<null>() } });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs, ['robot-sign-in: timeout']);
  assertEquals(t.calls, ['reader leaves']);
});

Deno.test('a robot that gets in too late is signed out all the same', async () => {
  const t = setup();
  const { signIn } = t.adapter;
  t.adapter.signIn = async (who) => {
    await wait(60);
    return signIn(who);
  };
  await handle(QUICK, t.adapter);
  assertEquals(t.runs, ['robot-sign-in: timeout']);
  await wait(60);
  assertEquals(t.calls, ['reader leaves']);
});

Deno.test('a block that lands too late is taken back, and one not made yet is left', async () => {
  let blocked = false;
  const slow = setup({
    reader: {
      block: async () => {
        await wait(60);
        blocked = true;
        return ok(null);
      },
      unblock: () => {
        blocked = false;
        return Promise.resolve(ok(null));
      },
    },
  });
  await handle(QUICK, slow.adapter);
  assertEquals(slow.runs.slice(2), ['robot-block: timeout']);
  await wait(60);
  assertEquals(blocked, false);
  const slower = setup({
    writer: {
      seesProfile: async () => {
        await wait(60);
        return ok(true);
      },
    },
  });
  await handle(QUICK, slower.adapter);
  await wait(60);
  assertEquals(
    slower.calls.some((c) => c.includes(' blocks ')),
    false,
  );
});

Deno.test('an undo that never answers doesn’t hold up the run', async () => {
  let times = 0;
  const t = setup({
    reader: { unblock: () => (times++ === 0 ? Promise.resolve(ok(null)) : never<null>()) },
  });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs[2], 'robot-block: undo:timeout');
});

Deno.test('a check that can’t finish fails the story and says nothing of a leak', async () => {
  for (const [world, code] of [
    [{ reader: { block: () => Promise.resolve(err('unknown')) } }, 'block:unknown'],
    [{ reader: { block: () => never<null>() } }, 'timeout'],
    [{ writer: { seesProfile: () => Promise.resolve(ok(false)) } }, 'before:not_seen'],
    [{ writer: { seesProfile: () => Promise.resolve(err('network')) } }, 'before:network'],
  ] as [World, string][]) {
    const t = setup(world);
    await handle(QUICK, t.adapter);
    assertEquals(t.runs.slice(2), [`robot-block: ${code}`]);
    // It is undone all the same.
    assertEquals(t.calls.filter((c) => c === 'reader unblocks writer-actor').length, 2);
  }
});

Deno.test('a block that stays is a failure of the story, not a leak', async () => {
  let times = 0;
  const t = setup({
    reader: {
      unblock: () => Promise.resolve(times++ === 0 ? ok(null) : err('network')),
    },
  });
  await handle(QUICK, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: undo:network', 'robot-leak: ok']);
});

Deno.test('a limit that did its job counts as refused, yet the run is a failed one', async () => {
  const t = setup({ adapter: { signIn: () => Promise.resolve(err('rate_limited')) } });
  await handle(QUICK, t.adapter);
  assertEquals(t.counted(), ['sign_in refused rate_limited']);
  assertEquals(t.runs, ['robot-sign-in: reader:rate_limited']);
  assertEquals(t.broke, []);
});

Deno.test('a code that isn’t on the list travels as other', async () => {
  const t = setup({ reader: { home: () => Promise.resolve(err('some_new_code')) } });
  await handle(QUICK, t.adapter);
  assertEquals(t.counted()[1], 'home failed other');
  assertEquals(t.runs[1], 'robot-home: load:some_new_code');
});

Deno.test('a run that can’t be recorded still tries and counts the stories', async () => {
  const t = setup({
    adapter: {
      startRun: () => Promise.resolve(err('network')),
      sendMetrics: () => Promise.resolve(false),
    },
  });
  assertEquals(
    await handle(QUICK, t.adapter),
    ok({ enabled: true, stories: { sign_in: 'ok', home: 'ok', block: 'ok' } }),
  );
  assertEquals(t.runs, []);
});

const TEXT = 'Robot check. This is removed again.';

Deno.test('the four that write: made, seen by the other robot, and taken away', async () => {
  const t = setup();
  const done = await handle(WRITING, t.adapter);
  assertEquals(
    done,
    ok({
      enabled: true,
      stories: { sign_in: 'ok', post: 'ok', photo: 'ok', comment: 'ok', message: 'ok' },
    }),
  );
  // Neither Home nor the block, which weren't asked for.
  assertEquals(t.runs, [
    'robot-sign-in: ok',
    'robot-post: ok',
    'robot-photo: ok',
    'robot-comment: ok',
    'robot-message: ok',
  ]);
  assertEquals(t.calls, [
    'tidies',
    `writer posts as writer-actor in group: ${TEXT}`,
    'writer deletes new-post',
    `writer posts as writer-actor in group: ${TEXT} (photo)`,
    'writer deletes new-post',
    'reader comments as reader-actor on post',
    'reader deletes comment',
    'writer writes in talk with reader-actor',
    'reader leaves',
    'writer leaves',
  ]);
  assertEquals(t.counted().slice(1), [
    'post worked none',
    'photo worked none',
    'comment worked none',
    'message worked none',
  ]);
  assertEquals(
    t.metrics.filter((m) => m.name === 'story.time').map((m) => m.value),
    [100, 100, 100, 100, 100],
  );
  assertEquals(
    t.metrics.filter((m) => !isListed(m)),
    [],
  );
});

Deno.test('the quick run writes nothing', async () => {
  const t = setup();
  await handle(QUICK, t.adapter);
  assertEquals(
    t.calls.filter((c) => /tidies|posts|comments|writes/.test(c)),
    [],
  );
});

Deno.test('what the other robot doesn’t see, or still sees, is named', async () => {
  const no = () => Promise.resolve(ok(false));
  const down = () => Promise.resolve(err('network'));
  for (const [story, world, code] of [
    ['post', { writer: { post: down } }, 'make:network'],
    ['post', { reader: { seesPost: no } }, 'see:not_seen'],
    ['post', { reader: { seesPost: down } }, 'see:network'],
    ['post', { writer: { deletePost: down } }, 'delete:network'],
    ['post', { reader: { seesPost: () => Promise.resolve(ok(true)) } }, 'delete:still_seen'],
    ['post', { told: [ok({ ...ROBOTS, group_id: null })] }, 'make:not_found'],
    ['photo', { writer: { sendPhoto: down } }, 'upload:network'],
    ['photo', { reader: { opensPhoto: no } }, 'open:not_seen'],
    ['comment', { reader: { comment: down } }, 'make:network'],
    ['comment', { writer: { seesComment: no } }, 'see:not_seen'],
    ['comment', { reader: { deleteComment: down } }, 'delete:network'],
    ['comment', { told: [ok({ ...ROBOTS, post_id: null })] }, 'make:not_found'],
    ['message', { writer: { openTalk: down } }, 'open:network'],
    ['message', { writer: { say: down } }, 'send:network'],
    ['message', { reader: { hears: no } }, 'see:not_seen'],
    ['message', { reader: { hears: () => never<boolean>() } }, 'timeout'],
  ] as [Story, World, string][]) {
    const t = setup(world);
    await handle([story], t.adapter);
    assertEquals(t.runs.slice(1), [`robot-${story.replace('_', '-')}: ${code}`]);
    assertEquals(t.broke, [`${story} ${code}`]);
    assertEquals(t.counted()[1], `${story} failed ${code.split(':').at(-1)}`);
  }
});

Deno.test('a post or comment that nobody saw is deleted all the same', async () => {
  const no = () => Promise.resolve(ok(false));
  const t = setup({ reader: { seesPost: no }, writer: { seesComment: no } });
  await handle(['post', 'comment'], t.adapter);
  assertEquals(
    t.calls.filter((c) => c.includes('deletes')),
    ['writer deletes new-post', 'reader deletes comment'],
  );
});

Deno.test('one that breaks holds up no other, nor does clearing away', async () => {
  const t = setup({
    writer: { post: () => never<string>() },
    adapter: { tidy: () => new Promise<void>(() => {}) },
  });
  await handle(['post', 'message'], t.adapter);
  assertEquals(t.runs.slice(1), ['robot-post: timeout', 'robot-message: ok']);
});

Deno.test('a limit on writing counts as refused, and never takes back an alert', async () => {
  const t = setup({ writer: { post: () => Promise.resolve(err('rate_limited')) } });
  await handle(['post'], t.adapter);
  assertEquals(t.runs[1], 'robot-post: make:rate_limited');
  assertEquals(t.counted()[1], 'post refused rate_limited');
  assertEquals(t.broke, []);
});

Deno.test('our own code breaking in a story is told with its place', async () => {
  const oops = new TypeError('x');
  const t = setup({ writer: { post: () => Promise.reject(oops) } });
  await handle(['post', 'comment'], t.adapter);
  assertEquals(t.runs.slice(1), ['robot-post: unknown', 'robot-comment: ok']);
  assertEquals(t.threw, [oops]);
});

Deno.test('on the very first run the comment goes on the post that was just made', async () => {
  const t = setup({ told: [ok({ ...ROBOTS, post_id: null })] });
  await handle(['block', 'comment'], t.adapter);
  assertEquals(t.runs.at(-1), 'robot-comment: ok');
  assertEquals(t.calls.includes('reader comments as reader-actor on new-post'), true);
});

Deno.test('a run that has gone on too long leaves the rest to the next one', async () => {
  const t = setup({ adapter: { writesMs: 500 } });
  await handle(WRITING, t.adapter);
  assertEquals(t.runs, ['robot-sign-in: ok', 'robot-post: ok']);
  assertEquals(t.calls.at(-1), 'writer leaves');
});

Deno.test('an event, a report and a request to join, each to its end', async () => {
  const t = setup();
  await handle(TOGETHER, t.adapter);
  assertEquals(t.runs, [
    'robot-sign-in: ok',
    'robot-going: ok',
    'robot-report: ok',
    'robot-join-group: ok',
  ]);
  assertEquals(t.calls, [
    'tidies',
    'writer makes an event as writer-actor in group',
    'reader goes to event',
    'writer cancels event',
    `writer posts as writer-actor in group: ${TEXT}`,
    'reader reports new-post',
    'keeper hides what case is about',
    'writer deletes new-post',
    'reader leaves group',
    'reader asks to join group',
    'keeper accepts the request of reader-actor',
    'reader leaves',
    'writer leaves',
    'keeper leaves',
  ]);
  assertEquals(
    t.metrics.filter((m) => !isListed(m)),
    [],
  );
  assertEquals(
    t.metrics.filter((m) => m.name === 'story.time').map((m) => m.value),
    [100, 100, 100, 100],
  );
});

Deno.test('where an event, a report or a request to join stops is named', async () => {
  const none = () => Promise.resolve(ok(null));
  const down = () => Promise.resolve(err('network'));
  for (const [story, world, code] of [
    ['going', { writer: { makeEvent: down } }, 'make:network'],
    ['going', { reader: { sayGoing: down } }, 'go:network'],
    ['going', { writer: { countGoing: none } }, 'see:not_seen'],
    ['going', { writer: { countGoing: () => Promise.resolve(ok(0)) } }, 'see:not_seen'],
    ['going', { writer: { countGoing: () => Promise.resolve(ok(2)) } }, 'see:not_seen'],
    ['going', { writer: { cancelEvent: down } }, 'cancel:network'],
    ['report', { keeper: { gate: down } }, 'keeper:gate:network'],
    ['report', { reader: { report: down } }, 'report:network'],
    ['report', { keeper: { findCase: none } }, 'see:not_seen'],
    ['report', { keeper: { hide: down } }, 'hide:network'],
    ['report', { keeper: { hide: none } }, 'hide:still_seen'],
    ['join_group', { keeper: { gate: down } }, 'keeper:gate:network'],
    ['join_group', { reader: { leaveGroup: down } }, 'leave:network'],
    [
      'join_group',
      { reader: { askToJoin: () => Promise.resolve(ok('joined')) } },
      'leave:still_seen',
    ],
    ['join_group', { reader: { askToJoin: down } }, 'ask:network'],
    ['join_group', { keeper: { findRequest: none } }, 'see:not_seen'],
    ['join_group', { keeper: { letIn: down } }, 'let_in:network'],
    ['join_group', { reader: { isMember: () => Promise.resolve(ok(false)) } }, 'in:not_seen'],
  ] as [Story, World, string][]) {
    const t = setup(world);
    await handle([story], t.adapter);
    assertEquals(t.runs.slice(1), [`robot-${story.replace('_', '-')}: ${code}`]);
    // What was made is taken away whatever came of it.
    const made = t.calls.filter((c) => / makes | posts /.test(c)).length;
    const gone = t.calls.filter((c) => / cancels | deletes /.test(c)).length;
    assertEquals(gone, code === 'cancel:network' ? 0 : made, code);
  }
});

Deno.test('a keeper that gets in too late is signed out, and nobody leaves the group', async () => {
  const t = setup();
  const { signIn } = t.adapter;
  t.adapter.signIn = async (robot) => {
    if (robot.account_id === 'keeper-account') await wait(60);
    return signIn(robot);
  };
  await handle(['join_group'], t.adapter);
  assertEquals(t.runs.slice(1), ['robot-join-group: timeout']);
  await wait(60);
  assertEquals(t.calls.at(-1), 'keeper leaves');
  assertEquals(t.calls.includes('reader leaves group'), false);
});

Deno.test('the keeper signs in once, and not for what doesn’t need it', async () => {
  const t = setup();
  let times = 0;
  const { signIn } = t.adapter;
  t.adapter.signIn = (robot) => {
    if (robot.account_id === 'keeper-account') times += 1;
    return signIn(robot);
  };
  await handle(['post', 'going'], t.adapter);
  assertEquals(times, 0);
  await handle(['report', 'join_group'], t.adapter);
  assertEquals(times, 1);
});
