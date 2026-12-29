import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { isListed, type Metric } from '../_shared/sentry.ts';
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

const never = <T>() => new Promise<Result<T>>(() => {});

interface World {
  told?: Result<Robots>[];
  /** Replaces one call of one robot. */
  reader?: Partial<SignedIn>;
  writer?: Partial<SignedIn>;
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
  let time = 0;
  const jobs: string[] = [];
  const broke: string[] = [];
  const told = world.told ?? [ok(ROBOTS)];

  const member = (name: 'reader' | 'writer'): SignedIn => ({
    gate: () => Promise.resolve(ok(null)),
    home: () => Promise.resolve(ok(12)),
    seesProfile: () => Promise.resolve(ok(!blocked || (world.leaks?.includes('profile') ?? false))),
    seesPost: () => Promise.resolve(ok(!blocked || (world.leaks?.includes('post') ?? false))),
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
    post: (as, group, text) => {
      calls.push(`${name} posts as ${as} in ${group}: ${text}`);
      return Promise.resolve(ok('new-post'));
    },
    signOut: () => {
      calls.push(`${name} leaves`);
      return Promise.resolve();
    },
    ...world[name],
  });
  const adapter: RobotAdapter = {
    storyMs: 40,
    recordMs: 40,
    clock: () => (time += 100),
    robots: () => Promise.resolve((told.length > 1 ? told.shift() : told[0]) ?? err('unknown')),
    makeRobots: () => {
      calls.push('makes robots');
      return Promise.resolve(ok(null));
    },
    signIn: ({ account_id }) =>
      Promise.resolve(ok(member(account_id === 'reader-account' ? 'reader' : 'writer'))),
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
  return { adapter, calls, runs, broke, leakStats, metrics, counted, isBlocked: () => blocked };
}

Deno.test('it takes no input', () => {
  assertEquals(parse(null), ok(null));
  assertEquals(parse({}), ok(null));
  assertEquals([parse({ account: 'x' }), parse([]), parse('x')], Array(3).fill(err('invalid')));
});

Deno.test('switched off, it does nothing', async () => {
  const { adapter, calls, runs, metrics } = setup({ told: [ok({ enabled: false })] });
  assertEquals(await handle(null, adapter), ok({ enabled: false }));
  assertEquals([calls, runs, metrics], [[], [], []]);
});

Deno.test('three stories that work, each recorded, counted and timed', async () => {
  const t = setup();
  assertEquals(
    await handle(null, t.adapter),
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
  assertEquals((await handle(null, t.adapter)).ok, true);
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
    assertEquals(await handle(null, t.adapter), err(code));
    assertEquals(t.runs, [`robot-sign-in: setup:${code}`]);
    assertEquals(t.metrics, []);
  }
});

Deno.test('a server that gives no answer counts as nobody signing in', async () => {
  for (const code of ['network', 'timeout', 'unknown']) {
    const t = setup({ told: [err(code)] });
    assertEquals(await handle(null, t.adapter), err(code));
    assertEquals(t.counted(), [`sign_in failed ${code}`]);
    assertEquals(t.runs, [`robot-sign-in: setup:${code}`]);
  }
  // So does one that never answers, and a record that can't be written holds up nothing.
  const t = setup({
    adapter: { robots: () => never<Robots>(), startRun: () => never<number>() },
  });
  assertEquals(await handle(null, t.adapter), err('timeout'));
  assertEquals(t.counted(), ['sign_in failed timeout']);
});

Deno.test('a broken sign-in is the only story that fails', async () => {
  const t = setup({ writer: { gate: () => Promise.resolve(err('rules_not_accepted')) } });
  assertEquals(
    await handle(null, t.adapter),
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
  await handle(null, t.adapter);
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
  await handle(null, t.adapter);
  assertEquals(t.counted()[1], 'home failed empty');
  const quiet = setup({
    reader: empty,
    told: [ok({ ...ROBOTS, home_has_posts: false } as Robots)],
  });
  await handle(null, quiet.adapter);
  assertEquals(quiet.counted()[1], 'home worked none');
});

Deno.test('no answer in time is a failure, and the rest goes on', async () => {
  const t = setup({ reader: { home: () => never<number>() } });
  await handle(null, t.adapter);
  assertEquals(t.runs[1], 'robot-home: timeout');
  assertEquals(t.runs[2], 'robot-block: ok');
});

Deno.test('what a block doesn’t hide is a leak, with an alert of its own', async () => {
  const t = setup({ leaks: ['post'] });
  await handle(null, t.adapter);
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
  await handle(null, t.adapter);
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
  await handle(null, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: check:leak', 'robot-leak: still_seen:post']);
  // Nor does a second look that gets no answer take back what the first one saw.
  let posts = 0;
  const again = setup({
    reader: {
      seesPost: () => Promise.resolve(++posts < 3 ? ok(true) : err('network')),
    },
  });
  await handle(null, again.adapter);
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
  await handle(null, t.adapter);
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
  await handle(null, slow.adapter);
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
  await handle(null, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: timeout']);
});

Deno.test('a robot whose way in hangs is signed out', async () => {
  const t = setup({ reader: { gate: () => never<null>() } });
  await handle(null, t.adapter);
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
  await handle(null, t.adapter);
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
  await handle(null, slow.adapter);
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
  await handle(null, slower.adapter);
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
  await handle(null, t.adapter);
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
    await handle(null, t.adapter);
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
  await handle(null, t.adapter);
  assertEquals(t.runs.slice(2), ['robot-block: undo:network', 'robot-leak: ok']);
});

Deno.test('a limit that did its job counts as refused, yet the run is a failed one', async () => {
  const t = setup({ adapter: { signIn: () => Promise.resolve(err('rate_limited')) } });
  await handle(null, t.adapter);
  assertEquals(t.counted(), ['sign_in refused rate_limited']);
  assertEquals(t.runs, ['robot-sign-in: reader:rate_limited']);
});

Deno.test('a code that isn’t on the list travels as other', async () => {
  const t = setup({ reader: { home: () => Promise.resolve(err('some_new_code')) } });
  await handle(null, t.adapter);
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
    await handle(null, t.adapter),
    ok({ enabled: true, stories: { sign_in: 'ok', home: 'ok', block: 'ok' } }),
  );
  assertEquals(t.runs, []);
});
