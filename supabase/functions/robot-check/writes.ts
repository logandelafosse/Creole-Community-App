// What the robots write, each to the end that a member would see: the other robot can read it.
// It is English, says what it is, and only robots ever see it (0154). What can be deleted is
// deleted at once; the rest goes with a later run (api.robots_tidy).

import { err, ok, type Result } from '../_shared/result.ts';
import type { Story } from '../_shared/sentry.ts';

export type Write = Exclude<Story, 'sign_in' | 'home' | 'block'>;

/** What a signed-in robot can do here. */
export interface Writer {
  post(as: string, group: string, text: string, photo?: string): Promise<Result<string>>;
  seesPost(post: string): Promise<Result<boolean>>;
  deletePost(post: string): Promise<Result<null>>;
  /** Uploads the picture that is always the same, and gives its ID. */
  sendPhoto(): Promise<Result<string>>;
  /** Whether that robot's picture opens. */
  opensPhoto(owner: string, photo: string): Promise<Result<boolean>>;
  comment(as: string, post: string, text: string): Promise<Result<string>>;
  seesComment(post: string, comment: string): Promise<Result<boolean>>;
  deleteComment(comment: string): Promise<Result<null>>;
  openTalk(actor: string): Promise<Result<string>>;
  say(talk: string, text: string): Promise<Result<string>>;
  hears(talk: string, message: string): Promise<Result<boolean>>;
  /** Makes an online event a week from now. */
  makeEvent(as: string, group: string, title: string): Promise<Result<string>>;
  sayGoing(event: string): Promise<Result<null>>;
  /** How many go, or null when the event doesn't show. */
  countGoing(event: string): Promise<Result<number | null>>;
  cancelEvent(event: string): Promise<Result<null>>;
  report(post: string): Promise<Result<null>>;
  /** The open case about this post in the group's queue, or null. */
  findCase(group: string, post: string): Promise<Result<string | null>>;
  /** Hides what the case is about. */
  hide(caseId: string): Promise<Result<null>>;
  leaveGroup(group: string): Promise<Result<null>>;
  /** `requested`, or `joined` for one who is in already. */
  askToJoin(group: string): Promise<Result<string>>;
  /** The request of this person to join, or null. */
  findRequest(group: string, actor: string): Promise<Result<string | null>>;
  letIn(request: string): Promise<Result<null>>;
  isMember(group: string): Promise<Result<boolean>>;
}

export interface Scene {
  reader: Writer;
  writer: Writer;
  /** The robot that runs the group. It signs in when a story first needs it. */
  keeper(late: () => boolean): Promise<Result<Writer>>;
  readerActor: string;
  writerActor: string;
  writerAccount: string;
  /** The robots' group, and the post in it that stays. */
  group: string | null;
  standing: string | null;
  clock(): number;
}

const TEXT = 'Robot check. This is removed again.';

/** Names the step in the code: `see:network`, or `see:not_seen` for a no. */
async function step<T>(name: string, work: Promise<Result<T>>): Promise<Result<T>> {
  const done = await work;
  return done.ok ? done : err(`${name}:${done.code}`);
}
async function sees(name: string, work: Promise<Result<boolean>>): Promise<Result<null>> {
  const done = await step(name, work);
  if (!done.ok) return done;
  return done.value ? ok(null) : err(`${name}:not_seen`);
}

/** Writes a post, lets `look` judge it, and deletes it whatever came of that. */
async function withPost(
  { reader, writer, writerActor, group, clock }: Scene,
  photo: string | undefined,
  from: number,
  look: (post: string) => Promise<Result<null>>,
): Promise<Result<{ ms: number }>> {
  if (group === null) return err('make:not_found');
  const post = await step('make', writer.post(writerActor, group, TEXT, photo));
  if (!post.ok) return post;
  const ms = clock() - from;
  const looked = await look(post.value);
  const deleted = await step('delete', writer.deletePost(post.value));
  if (!looked.ok) return looked;
  if (!deleted.ok) return deleted;
  const after = await step('delete', reader.seesPost(post.value));
  if (!after.ok) return after;
  return after.value ? err('delete:still_seen') : ok({ ms });
}

/** What was looked for, or `see:not_seen`. */
async function found<T>(work: Promise<Result<T | null>>): Promise<Result<T>> {
  const done = await step('see', work);
  if (!done.ok) return done;
  return done.value === null ? err('see:not_seen') : ok(done.value);
}

/**
 * `ms` is how long the person who writes would wait. Joining is last: while it is tried, the
 * reader is outside the group.
 */
export const WRITES: Record<
  Write,
  (scene: Scene, late: () => boolean) => Promise<Result<{ ms: number }>>
> = {
  post: (scene) =>
    withPost(scene, undefined, scene.clock(), (post) => sees('see', scene.reader.seesPost(post))),

  photo: async (scene) => {
    const from = scene.clock();
    const photo = await step('upload', scene.writer.sendPhoto());
    if (!photo.ok) return photo;
    return await withPost(scene, photo.value, from, () =>
      sees('open', scene.reader.opensPhoto(scene.writerAccount, photo.value)),
    );
  },

  comment: async ({ reader, writer, readerActor, standing, clock }) => {
    if (standing === null) return err('make:not_found');
    const from = clock();
    const comment = await step('make', reader.comment(readerActor, standing, TEXT));
    if (!comment.ok) return comment;
    const ms = clock() - from;
    const seen = await sees('see', writer.seesComment(standing, comment.value));
    const deleted = await step('delete', reader.deleteComment(comment.value));
    if (!seen.ok) return seen;
    return deleted.ok ? ok({ ms }) : deleted;
  },

  message: async ({ reader, writer, readerActor, clock }) => {
    const from = clock();
    const talk = await step('open', writer.openTalk(readerActor));
    if (!talk.ok) return talk;
    const message = await step('send', writer.say(talk.value, TEXT));
    if (!message.ok) return message;
    const ms = clock() - from;
    const heard = await sees('see', reader.hears(talk.value, message.value));
    return heard.ok ? ok({ ms }) : heard;
  },

  going: async ({ reader, writer, writerActor, group, clock }) => {
    if (group === null) return err('make:not_found');
    const made = await step('make', writer.makeEvent(writerActor, group, TEXT));
    if (!made.ok) return made;
    const event = made.value;
    const from = clock();
    const said = await step('go', reader.sayGoing(event));
    const ms = clock() - from;
    const count = said.ok ? await found(writer.countGoing(event)) : said;
    // It can't be deleted before those who go have been told, so that is left to the next day.
    const cancelled = await step('cancel', writer.cancelEvent(event));
    if (!count.ok) return count;
    if (count.value !== 1) return err('see:not_seen');
    return cancelled.ok ? ok({ ms }) : cancelled;
  },

  report: async (scene, late) => {
    const { reader, group, clock } = scene;
    const keeper = await step('keeper', scene.keeper(late));
    if (!keeper.ok) return keeper;
    let ms = 0;
    const done = await withPost(scene, undefined, clock(), async (post) => {
      const from = clock();
      const reported = await step('report', reader.report(post));
      ms = clock() - from;
      if (!reported.ok) return reported;
      const open = await found(keeper.value.findCase(group ?? '', post));
      if (!open.ok) return open;
      const hidden = await step('hide', keeper.value.hide(open.value));
      if (!hidden.ok) return hidden;
      const still = await step('hide', reader.seesPost(post));
      if (!still.ok) return still;
      return still.value ? err('hide:still_seen') : ok(null);
    });
    return done.ok ? ok({ ms }) : done;
  },

  join_group: async ({ reader, readerActor, group, clock, ...scene }, late) => {
    if (group === null) return err('leave:not_found');
    const keeper = await step('keeper', scene.keeper(late));
    if (!keeper.ok) return keeper;
    const left = await step('leave', reader.leaveGroup(group));
    if (!left.ok) return left;
    const from = clock();
    const asked = await step('ask', reader.askToJoin(group));
    if (!asked.ok) return asked;
    const ms = clock() - from;
    if (asked.value !== 'requested') return err('leave:still_seen');
    const request = await found(keeper.value.findRequest(group, readerActor));
    if (!request.ok) return request;
    const letIn = await step('let_in', keeper.value.letIn(request.value));
    if (!letIn.ok) return letIn;
    const inside = await sees('in', reader.isMember(group));
    return inside.ok ? ok({ ms }) : inside;
  },
};
