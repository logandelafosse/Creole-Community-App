// What I did on one screen that lists on others show at once, before their next
// refresh: whom I block or mute, and what I like. (Deleted posts are in
// post/removed.ts, edits and comment counts in post/edited.ts.) The server
// decides who is hidden from me; this only leaves out what it would leave out
// of a list read now. Forgotten at sign-out.
import { useEffect, useSyncExternalStore } from 'react';

/** People hidden from me by what I did here. */
export type HiddenPeople = {
  /** Whom I block: hidden everywhere, their messages in a group chat too. */
  blocked: ReadonlySet<string>;
  /** Whom I block or mute: hidden from posts, comments, notices and lists of people. */
  all: ReadonlySet<string>;
};

/** The moment a call was made, so a late answer can be told apart. */
export type Moment = { account: number; change: number };

const NOBODY: HiddenPeople = { blocked: new Set(), all: new Set() };
let blocked = new Set<string>();
let muted = new Set<string>();
let shown = NOBODY;
let at: Moment = { account: 0, change: 0 };
const watchers = new Set<() => void>();

/** Take it before a call; hand it back with the answer. */
export const moment = (): Moment => at;

function put(set: Set<string>, id: string, on: boolean | undefined): Set<string> {
  if (on === undefined || set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

function set(id: string, now: { blocking?: boolean; muting?: boolean }) {
  const nextBlocked = put(blocked, id, now.blocking);
  const nextMuted = put(muted, id, now.muting);
  if (nextBlocked === blocked && nextMuted === muted) return;
  blocked = nextBlocked;
  muted = nextMuted;
  shown = { blocked, all: new Set([...blocked, ...muted]) };
  at = { ...at, change: at.change + 1 };
  watchers.forEach((w) => w());
}

/** I blocked, unblocked, muted or unmuted someone, and the server took it. */
export function hidingChanged(
  actorId: string,
  now: { blocking?: boolean; muting?: boolean },
  asked: Moment,
): void {
  if (asked.account === at.account) set(actorId, now);
}

/** The server says whether I block or mute someone; an answer from before my last change is old. */
export function hidingRead(
  actorId: string,
  now: { blocking: boolean; muting: boolean },
  asked: Moment,
): void {
  if (asked === at) set(actorId, now);
}

function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
const read = () => shown;

/** Whom a list leaves out; a new value each time it changes. */
export function useHiddenPeople(): HiddenPeople {
  return useSyncExternalStore(watch, read, read);
}

type Liked = { type: 'post' | 'comment'; id: string; kind: string | null };
type OnLiked = (liked: Liked, from: object) => void;
const likeWatchers = new Set<OnLiked>();

/** My like (or taking it back) reached the server; `from` is the list that sent it. */
export function announceLike(liked: Liked, from: object, asked: Moment): void {
  if (asked.account === at.account) likeWatchers.forEach((w) => w(liked, from));
}

/** Calls `onLiked` for each like sent while the list is mounted. Pass a stable function. */
export function useLikes(onLiked: OnLiked): void {
  useEffect(() => {
    likeWatchers.add(onLiked);
    return () => {
      likeWatchers.delete(onLiked);
    };
  }, [onLiked]);
}

/** Forget everything: on sign-out, and between tests. Answers to earlier calls count no more. */
export function clearChanges(): void {
  blocked = new Set();
  muted = new Set();
  shown = NOBODY;
  at = { account: at.account + 1, change: 0 };
  watchers.forEach((w) => w());
}
