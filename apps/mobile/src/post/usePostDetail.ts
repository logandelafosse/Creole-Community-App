// One post and its comments (K54), for the post screen. Reads go through
// content.getPost and content.listComments, which carry each author's name
// and picture (none for a hidden profile). My new comment is added from
// add_comment's answer, so it shows without a refresh; others' comments show
// on a pull to refresh or the next visit (there is no live channel yet).
// Likes on the post and its comments go through useReactions: they change at
// once, are sent one at a time, and go back if the server refuses them. A
// comment I delete leaves the list at once and comes back if the delete fails.
import type { MyActor } from '@kv/actors';
import {
  addComment as sendComment,
  deleteComment as removeComment,
  deletePost as removePost,
  editPost as sendEdit,
  getPost,
  listComments,
  type AuthoredPost,
  type Comment,
  type CommentCursor,
  type PostEdit,
} from '@kv/content';
import type { Client } from '@kv/kernel';
import { useSendKey } from '@kv/kernel/native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useHiddenPeople } from '@/changes';
import { useReactions } from '@/feed/useReactions';
import { announcePostEdit } from '@/post/edited';

export type PostDetailState =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'gone' }
  | { kind: 'private_group'; groupId: string }
  | {
      kind: 'ready';
      post: AuthoredPost;
      /** The server allows sharing it outside the app (never a private group's post). */
      shareable: boolean;
      comments: Comment[];
      next: CommentCursor | null;
    };

type Ready = Extract<PostDetailState, { kind: 'ready' }>;
type LikeTarget = { type: 'post' | 'comment'; id: string };

const NONE: Comment[] = [];
// The server's answers for a post id that can't name a post, or names none.
const GONE_CODES = new Set(['invalid', 'not_found']);

export function usePostDetail(client: Client, postId: string) {
  const [state, setState] = useState<PostDetailState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The code of the last refused action (like, comment, delete, edit).
  const [actionError, setActionError] = useState<string | null>(null);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });
  const loads = useRef(0);
  // Bumped when a read of the post and its first comments starts, and when my
  // comment is added or deleted: a read that started before then is dropped,
  // as its answer would put back the list as it was.
  const firstPage = useRef(0);
  // My comments added here that no page from the server has brought yet;
  // they stay last until one does.
  const local = useRef(new Set<string>());

  const update = useCallback((change: (s: Ready) => Ready) => {
    setState((s) => (s.kind === 'ready' ? change(s) : s));
  }, []);

  // Reads the post and its first comments. Null when a newer read has started,
  // or my comment was added or deleted, since.
  const read = useCallback(async (): Promise<PostDetailState | null> => {
    loads.current++;
    const ticket = ++firstPage.current;
    const [post, page] = await Promise.all([getPost(client, postId), listComments(client, postId)]);
    if (ticket !== firstPage.current) return null;
    if (!post.ok) {
      return GONE_CODES.has(post.code) ? { kind: 'gone' } : { kind: 'error', code: post.code };
    }
    const found = post.value;
    if (!found.available) {
      return found.reason === 'private_group'
        ? { kind: 'private_group', groupId: found.groupId }
        : { kind: 'gone' };
    }
    if (!page.ok) {
      return page.code === 'not_found' ? { kind: 'gone' } : { kind: 'error', code: page.code };
    }
    return {
      kind: 'ready',
      post: found.post,
      shareable: found.shareable,
      comments: page.value.items,
      next: page.value.next,
    };
  }, [client, postId]);

  const apply = useCallback((next: PostDetailState | null) => {
    if (!next) return;
    local.current.clear();
    setMoreError(null);
    setState(next);
  }, []);

  const load = useCallback(async () => apply(await read()), [read, apply]);

  useEffect(() => {
    void read().then(apply);
  }, [read, apply]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setActionError(null);
    // A read dropped because my comment was added or deleted meanwhile is
    // made once more, so the pull still brings the list up to date.
    const next = (await read()) ?? (await read());
    // One that failed says so and leaves what is there: an article's page would load again.
    if (next?.kind === 'error' && latest.current.kind === 'ready') setActionError(next.code);
    else apply(next);
    setRefreshing(false);
  }, [read, apply]);

  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    const s = latest.current;
    if (s.kind !== 'ready' || !s.next || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    const ticket = loads.current;
    const page = await listComments(client, postId, s.next);
    setLoadingMore(false);
    if (ticket !== loads.current) return;
    if (!page.ok) return setMoreError(page.code);
    // The page goes in server order after what was loaded; a comment of mine
    // it brings replaces the copy added here, and mine not yet brought stay last.
    const ids = new Set(page.value.items.map((c) => c.id));
    for (const id of ids) local.current.delete(id);
    update((r) => {
      const kept = r.comments.filter((c) => !ids.has(c.id));
      return {
        ...r,
        next: page.value.next,
        comments: [
          ...kept.filter((c) => !local.current.has(c.id)),
          ...page.value.items,
          ...kept.filter((c) => local.current.has(c.id)),
        ],
      };
    });
  }, [client, postId, loadingMore, update]);

  const ready = state.kind === 'ready' ? state : null;
  const posts = useMemo(() => (ready ? [ready.post] : []), [ready]);
  const postLikes = useReactions(client, 'post', posts, setActionError);
  const commentLikes = useReactions(client, 'comment', ready?.comments ?? NONE, setActionError);
  // Someone I just blocked or muted: their post is gone and their comments leave.
  const hidden = useHiddenPeople().all;
  const comments = commentLikes.items.filter((c) => !hidden.has(c.authorActorId));
  const post = postLikes.items[0] ?? ready?.post;
  const commentCount = post
    ? Math.max(0, post.commentCount - (commentLikes.items.length - comments.length))
    : null;
  const shown: PostDetailState =
    ready && post && commentCount !== null
      ? hidden.has(post.authorActorId)
        ? { kind: 'gone' }
        : { ...ready, post: { ...post, commentCount }, comments }
      : state;
  // The lists under this screen show the same count.
  useEffect(() => {
    if (commentCount !== null) announcePostEdit(postId, { commentCount });
  }, [postId, commentCount]);

  const { toggle: likePost } = postLikes;
  const { toggle: likeComment } = commentLikes;
  const toggleLike = useCallback(
    (target: LikeTarget) => {
      setActionError(null);
      if (target.type === 'post') likePost(target.id);
      else likeComment(target.id);
    },
    [likePost, likeComment],
  );

  const sendKey = useSendKey();
  /**
   * Adds my comment; true when the server took it (the draft can be cleared). The same
   * comment again after a lost answer adds one.
   */
  const addComment = useCallback(
    async (text: string, actingAs: MyActor) => {
      setActionError(null);
      const comment = { postId, text, actingAs: actingAs.id };
      const res = await sendKey.send(comment, (key) => sendComment(client, comment, key));
      if (!res.ok) {
        setActionError(res.code);
        return false;
      }
      const mine: Comment = {
        id: res.value.id,
        authorActorId: actingAs.id,
        text,
        state: res.value.state,
        createdAt: new Date().toISOString(),
        mine: true,
        reactions: {},
        myReaction: null,
        author: {
          actorId: actingAs.id,
          kind: actingAs.kind,
          name: actingAs.name,
          avatarMediaId: actingAs.avatarMediaId,
          hidden: false,
        },
      };
      if (latest.current.kind === 'ready') firstPage.current++;
      local.current.add(mine.id);
      update((r) => ({
        ...r,
        comments: [...r.comments.filter((c) => c.id !== mine.id), mine],
        post: {
          ...r.post,
          // Already here when a refresh brought it before the repeat's answer.
          commentCount: r.post.commentCount + (r.comments.some((c) => c.id === mine.id) ? 0 : 1),
        },
      }));
      return true;
    },
    [client, postId, sendKey, update],
  );

  const deleteComment = useCallback(
    async (id: string) => {
      const s = latest.current;
      if (s.kind !== 'ready') return;
      const at = s.comments.findIndex((c) => c.id === id);
      const gone = s.comments[at];
      if (!gone) return;
      setActionError(null);
      firstPage.current++;
      update((r) => ({
        ...r,
        comments: r.comments.filter((c) => c.id !== id),
        post: { ...r.post, commentCount: Math.max(0, r.post.commentCount - 1) },
      }));
      const res = await removeComment(client, id);
      if (res.ok) {
        firstPage.current++;
        // A refresh while the delete was out may have brought it back.
        update((r) =>
          r.comments.some((c) => c.id === id)
            ? {
                ...r,
                comments: r.comments.filter((c) => c.id !== id),
                post: { ...r.post, commentCount: Math.max(0, r.post.commentCount - 1) },
              }
            : r,
        );
        return;
      }
      update((r) => {
        // A refresh while the delete was out may have brought it back already.
        if (r.comments.some((c) => c.id === id)) return r;
        const comments = [...r.comments];
        comments.splice(Math.min(at, comments.length), 0, gone);
        return { ...r, comments, post: { ...r.post, commentCount: r.post.commentCount + 1 } };
      });
      setActionError(res.code);
    },
    [client, update],
  );

  /** Deletes the post; true when it is gone. */
  const deletePost = useCallback(async () => {
    setActionError(null);
    const res = await removePost(client, postId);
    // Only an event's post is refused as invalid: its event is still on, or people are
    // still being told that it was cancelled.
    if (!res.ok) setActionError(res.code === 'invalid' ? 'event_post_kept' : res.code);
    return res.ok;
  }, [client, postId]);

  /** Saves an edit; null when saved, else the refusal's code. */
  const editPost = useCallback(
    async (patch: PostEdit): Promise<string | null> => {
      const s = latest.current;
      const res = await sendEdit(client, postId, patch);
      if (!res.ok) return res.code;
      if (s.kind !== 'ready') return null;
      const change = {
        text: patch.text === undefined ? s.post.text : patch.text || null,
        contentLanguage: patch.contentLanguage ?? s.post.contentLanguage,
        state: res.value.state,
        editedAt: new Date().toISOString(),
      };
      update((r) => ({ ...r, post: { ...r.post, ...change } }));
      announcePostEdit(postId, change);
      return null;
    },
    [client, postId, update],
  );

  return {
    state: shown,
    refreshing,
    loadingMore,
    moreError,
    actionError,
    refresh,
    retry,
    loadMore,
    toggleLike,
    addComment,
    deleteComment,
    deletePost,
    editPost,
  };
}
