// What the robots write, each to the end that a member would see: the other robot can read it.
// It is English, says what it is, and only robots ever see it (0154). What can be deleted is
// deleted at once; the rest goes with a later run (api.robots_tidy).

import { err, ok, type Result } from '../_shared/result.ts';
import type { Story } from '../_shared/sentry.ts';

export type Write = Extract<Story, 'post' | 'photo' | 'comment' | 'message'>;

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
}

export interface Scene {
  reader: Writer;
  writer: Writer;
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

/** `ms` is how long the person who writes would wait. */
export const WRITES: Record<Write, (scene: Scene) => Promise<Result<{ ms: number }>>> = {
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
};
