// robot-check: our own robots do what members do, so that we hear when a story breaks
// (monitoring plan, "The robot member"). Cron calls it every 5 minutes, and it does nothing
// until ops.switch_robot(true).
//
// One run, three stories, each with its own record (kernel.job_runs), its own health check
// and its own numbers in Sentry:
// - sign_in: the reader and the writer sign in and the app lets them in.
// - home: the reader loads Home, and it isn't empty when it shouldn't be.
// - block: the reader blocks the writer, neither sees the other, and the block is undone.
// When signing in fails the other two aren't tried, so the alert names the story that broke.
// A block that hides nothing is a leak: robot-leak fails too, and that alert is urgent.
//
// A robot sees members' posts on Home. The adapter counts them and passes on the count only.

import { err, ok, type Result } from '../_shared/result.ts';
import { storyCode, type Metric, type Story } from '../_shared/sentry.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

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
export interface SignedIn {
  /** ok when the app would open: an active account with the rules accepted. */
  gate(): Promise<Result<null>>;
  /** How many posts Home shows. */
  home(): Promise<Result<number>>;
  seesProfile(actor: string): Promise<Result<boolean>>;
  seesPost(post: string): Promise<Result<boolean>>;
  block(actor: string): Promise<Result<null>>;
  unblock(actor: string): Promise<Result<null>>;
  /** Posts to the robots' group and returns the post. */
  post(as: string, group: string, text: string): Promise<Result<string>>;
  signOut(): Promise<void>;
}

export type Job = 'robot-sign-in' | 'robot-home' | 'robot-block' | 'robot-leak';

export interface RobotAdapter {
  /** How long one story may take: after this a person would have given up. */
  storyMs: number;
  /** Milliseconds, to time a step. */
  clock(): number;
  robots(): Promise<Result<Robots>>;
  /** Makes three new accounts and puts them on the list. */
  makeRobots(): Promise<Result<null>>;
  signIn(robot: Robot): Promise<Result<SignedIn>>;
  startRun(job: Job): Promise<Result<number>>;
  finishRun(run: number, code: string | null, stats: Record<string, number>): Promise<void>;
  /** Never throws. False when Sentry didn't take them all, which fails no story. */
  sendMetrics(metrics: Metric[]): Promise<boolean>;
}

/** For each story tried, `ok` or the step and code it ended on. */
export type RobotOutput = { enabled: false } | { enabled: true; stories: Record<string, string> };

/** Only robots ever see it (0154). */
export const STANDING_POST = 'Robot check. This post stays here to test blocks.';

const JOBS: Record<Story, Job> = {
  sign_in: 'robot-sign-in',
  home: 'robot-home',
  block: 'robot-block',
};

export function parse(body: unknown): Result<null> {
  const empty = body === null || (typeof body === 'object' && Object.keys(body).length === 0);
  return empty && !Array.isArray(body) ? ok(null) : err('invalid');
}

/** The work's result, or `timeout` when it takes too long; a throw is `unknown`. */
async function within<T>(ms: number, work: Promise<Result<T>>): Promise<Result<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Result<T>>((resolve) => {
    timer = setTimeout(() => resolve(err('timeout')), ms);
  });
  try {
    return await Promise.race([work.catch(() => err('unknown')), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Names the step in the code, so the run's record says where it stopped: `block:timeout`. */
async function step<T>(name: string, work: Promise<Result<T>>): Promise<Result<T>> {
  const done = await work;
  return done.ok ? done : err(`${name}:${done.code}`);
}

/** The code without its step. */
const bare = (code: string) => code.slice(code.lastIndexOf(':') + 1);

interface Pair {
  reader: SignedIn;
  writer: SignedIn;
  readerActor: string;
  writerActor: string;
}

/** What shows between the two: each of these must before a block, and none may during it. */
async function look(pair: Pair, post: string): Promise<Result<string[]>> {
  const views = {
    writer: pair.reader.seesProfile(pair.writerActor),
    post: pair.reader.seesPost(post),
    reader: pair.writer.seesProfile(pair.readerActor),
  };
  const seen: string[] = [];
  let failed: string | undefined;
  for (const [name, view] of Object.entries(views)) {
    const sees = await view;
    if (!sees.ok) failed ??= sees.code;
    else if (sees.value) seen.push(name);
  }
  return failed === undefined ? ok(seen) : err(failed);
}

interface Blocked {
  ms: number;
  /** What still showed although blocked. */
  leaks: string[];
}

async function tryBlock(
  adapter: RobotAdapter,
  pair: Pair,
  group: string | null,
  standing: string | null,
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
  }
  // Without this, a block that hides nothing new would pass.
  const before = await step('before', look(pair, post));
  if (!before.ok) return before;
  if (before.value.length < 3) return err('before:not_seen');

  const from = adapter.clock();
  const blocked = await step('block', pair.reader.block(pair.writerActor));
  if (!blocked.ok) return blocked;
  const ms = adapter.clock() - from;

  let during = await step('check', look(pair, post));
  if (during.ok && during.value.length > 0) {
    // Another run at the same moment may have undone the block, so look twice.
    const again = await step('block', pair.reader.block(pair.writerActor));
    if (!again.ok) return again;
    during = await step('check', look(pair, post));
  }
  return during.ok ? ok({ ms, leaks: during.value }) : during;
}

export async function handle(_input: null, adapter: RobotAdapter): Promise<Result<RobotOutput>> {
  const stories: Record<string, string> = {};
  const metrics: Metric[] = [];
  const signedIn: SignedIn[] = [];

  /** Tries one story, records it, and counts it. */
  const tell = async <T extends { ms: number }>(
    story: Story,
    work: () => Promise<Result<T>>,
  ): Promise<T | null> => {
    const run = await adapter.startRun(JOBS[story]);
    const done = await work();
    const code = done.ok ? null : done.code;
    stories[story] = code ?? 'ok';
    const reason = code === null ? 'none' : storyCode(bare(code));
    const outcome = code === null ? 'worked' : reason === 'rate_limited' ? 'refused' : 'failed';
    metrics.push({
      name: 'story',
      value: 1,
      words: { story, outcome, code: reason, source: 'robot' },
    });
    const stats: Record<string, number> = {};
    if (done.ok) {
      stats.ms = Math.round(done.value.ms);
      metrics.push({ name: 'story.time', value: stats.ms, words: { story, source: 'robot' } });
    }
    if (run.ok) await adapter.finishRun(run.value, code, stats);
    return done.ok ? done.value : null;
  };

  /** Not a story: what must be there before one. Still a failed run, so that it is heard. */
  const notReady = async (code: string): Promise<Result<RobotOutput>> => {
    const run = await adapter.startRun(JOBS.sign_in);
    if (run.ok) await adapter.finishRun(run.value, `setup:${code}`, {});
    return err(code);
  };

  let told = await adapter.robots();
  if (told.ok && told.value.enabled && told.value.robots === null) {
    const made = await adapter.makeRobots();
    if (!made.ok) return await notReady(made.code);
    told = await adapter.robots();
  }
  if (!told.ok) return await notReady(told.code);
  if (!told.value.enabled) return ok({ enabled: false });
  const { robots, group_id, post_id, home_has_posts } = told.value;
  const { reader: readerRobot, writer: writerRobot, keeper } = robots ?? {};
  // Someone deleted one: all three go before new ones are made.
  if (!readerRobot || !writerRobot || !keeper) return await notReady('robots_missing');

  const enter = async (robot: Robot): Promise<Result<SignedIn>> => {
    const member = await adapter.signIn(robot);
    if (!member.ok) return member;
    signedIn.push(member.value);
    const gate = await step('gate', member.value.gate());
    return gate.ok ? member : gate;
  };

  try {
    const both = await tell('sign_in', () =>
      within(
        adapter.storyMs,
        (async () => {
          const from = adapter.clock();
          const reader = await step('reader', enter(readerRobot));
          if (!reader.ok) return reader;
          const ms = adapter.clock() - from;
          const writer = await step('writer', enter(writerRobot));
          return writer.ok ? ok({ ms, reader: reader.value, writer: writer.value }) : writer;
        })(),
      ),
    );
    if (both === null) return ok({ enabled: true, stories });
    const pair: Pair = {
      reader: both.reader,
      writer: both.writer,
      readerActor: readerRobot.actor_id,
      writerActor: writerRobot.actor_id,
    };

    await tell('home', () =>
      within(
        adapter.storyMs,
        (async () => {
          const from = adapter.clock();
          const home = await step('load', pair.reader.home());
          if (!home.ok) return home;
          if (home.value === 0 && home_has_posts) return err('load:empty');
          return ok({ ms: adapter.clock() - from });
        })(),
      ),
    );

    // null: the check didn't get to its end, so it says nothing about a leak.
    const check: { leaks: string[] | null } = { leaks: null };
    await tell('block', async () => {
      const tried = await within(adapter.storyMs, tryBlock(adapter, pair, group_id, post_id));
      // Whatever happened, the two must see each other again.
      const undone = await step(
        'undo',
        within(adapter.storyMs, pair.reader.unblock(pair.writerActor)),
      );
      if (!tried.ok) return tried;
      check.leaks = tried.value.leaks;
      if (tried.value.leaks.length > 0) return err('check:leak');
      return undone.ok ? tried : undone;
    });
    if (check.leaks !== null) {
      const run = await adapter.startRun('robot-leak');
      const code = check.leaks.length > 0 ? `still_seen:${check.leaks.join('+')}` : null;
      if (run.ok) await adapter.finishRun(run.value, code, { seen: check.leaks.length });
    }
    return ok({ enabled: true, stories });
  } finally {
    await Promise.all([
      adapter.sendMetrics(metrics),
      ...signedIn.map((member) =>
        within(
          adapter.storyMs,
          member.signOut().then(() => ok(null)),
        ),
      ),
    ]);
  }
}

export const spec: FunctionSpec<null, RobotOutput, RobotAdapter> = {
  name: 'robot-check',
  callers: ['cron', 'service'],
  parse,
  handle,
};
