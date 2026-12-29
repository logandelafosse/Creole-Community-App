// robot-check: our own robots do what members do, so that we hear when a story breaks
// (monitoring plan, "The robot member"). Cron calls it at the pace set, and it does nothing
// until ops.robots_every(15).
//
// Each story has its own record (kernel.job_runs), its own health check and its own numbers in
// Sentry. The three quick ones:
// - sign_in: the reader and the writer sign in and the app lets them in.
// - home: the reader loads Home, and it isn't empty when it shouldn't be.
// - block: the reader blocks the writer, neither sees the other, and the block is undone.
// When signing in fails no other is tried. A block that hides nothing is a leak: robot-leak
// fails too, and that alert is urgent.
// The seven that write (writes.ts) run when {"stories": [...]} names them: the database does so
// once a day, and whoever put an update on the server does so after it.
//
// A robot sees members' posts on Home. The adapter counts them and passes on the count only.

import { err, ok, type Result } from '../_shared/result.ts';
import { STORIES, storyCode, type Metric, type Outcome, type Story } from '../_shared/sentry.ts';
import type { FunctionSpec } from '../_shared/serve.ts';
import { type Scene, type Writer, WRITES } from './writes.ts';

export interface Robot {
  account_id: string;
  actor_id: string;
}

/** What api.robots() says. */
export type Robots =
  | { enabled: false }
  | {
      enabled: true;
      /** null until they are made. */
      robots: { writer?: Robot; reader?: Robot; keeper?: Robot } | null;
      group_id: string | null;
      /** The writer's post that stays in the robots' group. */
      post_id: string | null;
      /** A member has posted to everyone, so Home can't be empty. */
      home_has_posts: boolean;
    };

/** A robot that is signed in. Every call goes the way the app's does. */
export interface SignedIn extends Writer {
  /** ok when the app would open: an active account with the rules accepted. */
  gate(): Promise<Result<null>>;
  /** How many posts Home shows. */
  home(): Promise<Result<number>>;
  seesProfile(actor: string): Promise<Result<boolean>>;
  block(actor: string): Promise<Result<null>>;
  unblock(actor: string): Promise<Result<null>>;
  signOut(): Promise<void>;
}

type Dashed<S extends string> = S extends `${infer A}_${infer B}` ? `${A}-${B}` : S;
export type Job = `robot-${Dashed<Story>}` | 'robot-leak';

export interface RobotAdapter {
  /** How long one story may take: after this a person would have given up. */
  storyMs: number;
  /** After this long no other writing story is begun: the server ends a run at 150 s. */
  writesMs: number;
  /** How long reading or writing a run's record may take. */
  recordMs: number;
  /** Milliseconds, to time a step. */
  clock(): number;
  robots(): Promise<Result<Robots>>;
  /** Makes three new accounts and puts them on the list. */
  makeRobots(): Promise<Result<null>>;
  signIn(robot: Robot): Promise<Result<SignedIn>>;
  /** Clears away what robots wrote before today. A failure only goes to the log. */
  tidy(): Promise<void>;
  /** Our own code broke. */
  threw(e: unknown): void;
  startRun(job: Job): Promise<Result<number>>;
  finishRun(run: number, code: string | null, stats: Record<string, number>): Promise<void>;
  /** Tells the logs where a story broke. */
  storyFailed(story: Story, code: string): void;
  /** Never throws. False when Sentry didn't take them all, which fails no story. */
  sendMetrics(metrics: Metric[]): Promise<boolean>;
}

/** For each story tried, `ok` or the step and code it ended on. */
export type RobotOutput = { enabled: false } | { enabled: true; stories: Record<string, string> };

/** Only robots ever see it (0154). */
export const STANDING_POST = 'Robot check. This post stays here to test blocks.';

const jobOf = (story: Story) => `robot-${story.replace('_', '-')}` as Job;

const QUICK: readonly Story[] = ['sign_in', 'home', 'block'];

/** {"stories": ["home", "post"]}, or nothing for the quick three. */
export function parse(body: unknown): Result<readonly Story[]> {
  if (body === null) return ok(QUICK);
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  const { stories = QUICK, ...rest } = body as { stories?: unknown };
  const known =
    Array.isArray(stories) &&
    stories.length > 0 &&
    stories.every((s) => (STORIES as readonly unknown[]).includes(s));
  return known && Object.keys(rest).length === 0 ? ok(stories as Story[]) : err('invalid');
}

/**
 * The work's result, or `timeout` when it takes too long; a throw is `unknown`. Work can't be
 * stopped from outside, so it is given `late`, to ask before it leaves something behind.
 */
async function within<T>(
  adapter: Pick<RobotAdapter, 'storyMs' | 'recordMs' | 'threw'>,
  limit: 'storyMs' | 'recordMs',
  work: (late: () => boolean) => Promise<Result<T>>,
): Promise<Result<T>> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<Result<T>>((resolve) => {
    timer = setTimeout(() => {
      over = true;
      resolve(err('timeout'));
    }, adapter[limit]);
  });
  const failed = (e: unknown): Result<T> => {
    adapter.threw(e);
    return err('unknown');
  };
  try {
    return await Promise.race([work(() => over).catch(failed), tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

/** Names the step in the code, so the run's record says where it stopped: `block:timeout`. */
async function step<T>(name: string, work: Promise<Result<T>>): Promise<Result<T>> {
  const done = await work;
  return done.ok ? done : err(`${name}:${done.code}`);
}

/** Codes of a server that doesn't answer, or not with sense. */
const DOWN: readonly string[] = ['network', 'timeout', 'unknown'];

/** The code without its step. */
const bare = (code: string) => code.slice(code.lastIndexOf(':') + 1);

interface Pair {
  reader: SignedIn;
  writer: SignedIn;
  readerActor: string;
  writerActor: string;
}

interface Look {
  seen: string[];
  /** Set when a view gave no answer; `seen` still holds what the others showed. */
  failed?: string;
}

/** What shows between the two: each of these must before a block, and none may during it. */
async function look(pair: Pair, post: string): Promise<Look> {
  const views = {
    writer: pair.reader.seesProfile(pair.writerActor),
    post: pair.reader.seesPost(post),
    reader: pair.writer.seesProfile(pair.readerActor),
  };
  const found: Look = { seen: [] };
  for (const [name, view] of Object.entries(views)) {
    const sees = await view;
    if (!sees.ok) found.failed ??= sees.code;
    else if (sees.value) found.seen.push(name);
  }
  return found;
}

interface Blocked {
  ms: number;
  /** What still showed although blocked. */
  leaks: string[];
  /** Whether it took a second block to hide them. */
  retried: boolean;
}

async function tryBlock(
  adapter: RobotAdapter,
  pair: Pair,
  group: string | null,
  standing: string | null,
  late: () => boolean,
  /** What the first look saw, for when there is no time for a second. */
  firstSaw: string[],
  /** Told the post that stays, when this makes it. */
  stays: (post: string) => void,
): Promise<Result<Blocked>> {
  // A run that was cut short leaves its block behind.
  const clean = await step('clean', pair.reader.unblock(pair.writerActor));
  if (!clean.ok) return clean;
  let post = standing;
  if (post === null) {
    if (group === null) return err('post:not_found');
    const made = await step('post', pair.writer.post(pair.writerActor, group, STANDING_POST));
    if (!made.ok) return made;
    post = made.value;
    stays(post);
  }
  // Without this, a block that hides nothing new would pass.
  const before = await look(pair, post);
  if (before.failed) return err(`before:${before.failed}`);
  if (before.seen.length < 3) return err('before:not_seen');
  if (late()) return err('timeout');

  const from = adapter.clock();
  const blocked = await step('block', pair.reader.block(pair.writerActor));
  const ms = adapter.clock() - from;
  // The run has undone the block already, before this one landed.
  if (late()) await pair.reader.unblock(pair.writerActor);
  if (!blocked.ok) return blocked;

  const first = await look(pair, post);
  // Past the limit the block is being undone, so what shows then is no leak.
  if (!late()) firstSaw.push(...first.seen);
  if (first.seen.length === 0) {
    return first.failed ? err(`check:${first.failed}`) : ok({ ms, leaks: [], retried: false });
  }
  if (late()) return err('timeout');
  // Another run at the same moment may have undone the block, so block and look once more.
  // Only a look that finds nothing takes back what the first one saw.
  const again = await pair.reader.block(pair.writerActor);
  if (late()) await pair.reader.unblock(pair.writerActor);
  const second = again.ok ? await look(pair, post) : { ...first, failed: again.code };
  const leaks = second.seen.length > 0 || !second.failed ? second.seen : first.seen;
  return ok({ ms, leaks, retried: true });
}

export async function handle(
  wanted: readonly Story[],
  adapter: RobotAdapter,
): Promise<Result<RobotOutput>> {
  const stories: Record<string, string> = {};
  const metrics: Metric[] = [];
  const signedIn: SignedIn[] = [];

  const count = (story: Story, outcome: Outcome, code: string) =>
    metrics.push({ name: 'story', value: 1, words: { story, outcome, code, source: 'robot' } });

  const start = (job: Job) => within(adapter, 'recordMs', () => adapter.startRun(job));
  const finish = async (
    run: Result<number>,
    code: string | null,
    stats: Record<string, number>,
  ) => {
    if (!run.ok) return;
    await within(adapter, 'recordMs', () =>
      adapter.finishRun(run.value, code, stats).then(() => ok(null)),
    );
  };

  /** Tries one story, records it, and counts it. */
  const tell = async <T extends { ms: number }>(
    story: Story,
    work: () => Promise<Result<T>>,
  ): Promise<T | null> => {
    const run = await start(jobOf(story));
    const done = await work();
    const code = done.ok ? null : done.code;
    stories[story] = code ?? 'ok';
    const reason = code === null ? 'none' : storyCode(bare(code));
    // A limit did its job, so it counts neither way. The run failed all the same: a limit set
    // too low by mistake must be heard.
    const refused = reason === 'rate_limited';
    if (code !== null && !refused) adapter.storyFailed(story, code);
    count(story, code === null ? 'worked' : refused ? 'refused' : 'failed', reason);
    const stats: Record<string, number> = {};
    if (done.ok) {
      stats.ms = Math.round(done.value.ms);
      metrics.push({ name: 'story.time', value: stats.ms, words: { story, source: 'robot' } });
    }
    await finish(run, code, stats);
    return done.ok ? done.value : null;
  };

  /** What must be there before a story. Still a failed run, so that it is heard. */
  const notReady = async (code: string): Promise<Result<RobotOutput>> => {
    await finish(await start(jobOf('sign_in')), `setup:${code}`, {});
    return err(code);
  };

  const began = adapter.clock();
  const ask = () => within(adapter, 'storyMs', () => adapter.robots());
  let told = await ask();
  if (told.ok && told.value.enabled && told.value.robots === null) {
    const made = await within(adapter, 'storyMs', () => adapter.makeRobots());
    if (!made.ok) return await notReady(made.code);
    told = await ask();
  }
  if (!told.ok) {
    // No answer to the simplest question: nobody can sign in either, so that is what it counts as.
    if (DOWN.includes(told.code)) {
      count('sign_in', 'failed', told.code);
      await adapter.sendMetrics(metrics);
    }
    return await notReady(told.code);
  }
  if (!told.value.enabled) return ok({ enabled: false });
  const { robots, group_id, post_id, home_has_posts } = told.value;
  const { reader: readerRobot, writer: writerRobot, keeper } = robots ?? {};
  // Someone deleted one: all three go before new ones are made.
  if (!readerRobot || !writerRobot || !keeper) return await notReady('robots_missing');

  const enter = async (robot: Robot, late: () => boolean): Promise<Result<SignedIn>> => {
    const member = await adapter.signIn(robot);
    if (!member.ok) return member;
    if (late()) {
      await member.value.signOut();
      return err('timeout');
    }
    signedIn.push(member.value);
    const gate = await step('gate', member.value.gate());
    return gate.ok ? member : gate;
  };

  try {
    const both = await tell('sign_in', () =>
      within(adapter, 'storyMs', async (late) => {
        const from = adapter.clock();
        const reader = await step('reader', enter(readerRobot, late));
        if (!reader.ok) return reader;
        const ms = adapter.clock() - from;
        const writer = await step('writer', enter(writerRobot, late));
        return writer.ok ? ok({ ms, reader: reader.value, writer: writer.value }) : writer;
      }),
    );
    if (both === null) return ok({ enabled: true, stories });
    const pair: Pair = {
      reader: both.reader,
      writer: both.writer,
      readerActor: readerRobot.actor_id,
      writerActor: writerRobot.actor_id,
    };

    if (wanted.includes('home')) {
      await tell('home', () =>
        within(adapter, 'storyMs', async () => {
          const from = adapter.clock();
          const home = await step('load', pair.reader.home());
          if (!home.ok) return home;
          if (home.value === 0 && home_has_posts) return err('load:empty');
          return ok({ ms: adapter.clock() - from });
        }),
      );
    }

    // null: the check didn't get to its end, so it says nothing about a leak.
    const check: { done: Blocked | null } = { done: null };
    let standing = post_id;
    const tryIt = async (): Promise<Result<Blocked>> => {
      const firstSaw: string[] = [];
      const tried = await within(adapter, 'storyMs', (late) =>
        tryBlock(adapter, pair, group_id, standing, late, firstSaw, (post) => (standing = post)),
      );
      // Whatever happened, the two must see each other again.
      const undone = await step(
        'undo',
        within(adapter, 'storyMs', () => pair.reader.unblock(pair.writerActor)),
      );
      if (!tried.ok) {
        if (firstSaw.length > 0) check.done = { ms: 0, leaks: firstSaw, retried: false };
        return tried;
      }
      check.done = tried.value;
      if (tried.value.leaks.length > 0) return err('check:leak');
      return undone.ok ? tried : undone;
    };
    if (wanted.includes('block')) await tell('block', tryIt);
    if (check.done !== null) {
      const { leaks, retried } = check.done;
      const code = leaks.length > 0 ? `still_seen:${leaks.join('+')}` : null;
      await finish(await start('robot-leak'), code, {
        seen: leaks.length,
        retried: Number(retried),
      });
    }

    const writes = Object.entries(WRITES).filter(([story]) => wanted.includes(story as Story));
    if (writes.length > 0) {
      await within(adapter, 'storyMs', () => adapter.tidy().then(() => ok(null)));
      let inside: SignedIn | null = null;
      const scene: Scene = {
        ...pair,
        keeper: async (late) => {
          if (inside) return ok(inside);
          const entered = await enter(keeper, late);
          if (entered.ok) inside = entered.value;
          return entered;
        },
        writerAccount: writerRobot.account_id,
        group: group_id,
        standing,
        clock: () => adapter.clock(),
      };
      for (const [story, write] of writes) {
        // It has no record then, so the next run tries it.
        if (adapter.clock() - began > adapter.writesMs) break;
        await tell(story as Story, () => within(adapter, 'storyMs', (late) => write(scene, late)));
      }
    }
    return ok({ enabled: true, stories });
  } finally {
    await Promise.all([
      adapter.sendMetrics(metrics),
      ...signedIn.map((member) =>
        within(adapter, 'storyMs', () => member.signOut().then(() => ok(null))),
      ),
    ]);
  }
}

export const spec: FunctionSpec<readonly Story[], RobotOutput, RobotAdapter> = {
  name: 'robot-check',
  callers: ['cron', 'service'],
  parse,
  handle,
};
