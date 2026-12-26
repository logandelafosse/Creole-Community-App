// Content: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Posts (K45), comments and reactions (K46), post edits (K47), screening notes (K49). The server decides who sees a post;
// this file calls the api functions and shapes their rows.
import { buildShareLink, err, ok, type Client, type Result, type SubjectRef } from '@kv/kernel';
import type { TKey } from '@kv/localization';

export type ContentLanguage = 'en' | 'fr' | 'lou' | 'es';

/** The languages a post can be tagged with, as the server allows them. */
export const CONTENT_LANGUAGES: readonly ContentLanguage[] = ['en', 'fr', 'lou', 'es'];

/** Each content language's name, for every picker and label that shows one. */
export const CONTENT_LANGUAGE_KEYS = {
  en: 'language.en',
  fr: 'language.fr',
  lou: 'language.lou',
  es: 'language.es',
} as const satisfies Record<ContentLanguage, TKey>;

export function isContentLanguage(value: unknown): value is ContentLanguage {
  return CONTENT_LANGUAGES.includes(value as ContentLanguage);
}

/**
 * Photos one post may hold. Must match `content.max_photos` in the server's
 * kernel.config (limits.test.ts checks the migrations); the server refuses
 * more with `too_many_photos`.
 */
export const MAX_POST_PHOTOS = 4;

/** Must match the checks on content.posts: text and link length in characters. */
export const POST_LIMITS = { text: 5000, link: 2048 } as const;

/** What the composer checks before sending. */
export type PostFields = { text: string; link: string; photoCount: number };

export type PostErrors = {
  /** No text, photo or link. */
  body?: 'empty';
  text?: 'too_long';
  link?: 'invalid' | 'too_long';
  photos?: 'too_many';
};

// Characters as the server counts them (code points), after trimming.
const chars = (s: string) => Array.from(s.trim()).length;
// The server's check on link_url.
const WEB_ADDRESS = /^https?:\/\/\S+$/;

/** Field errors for a post about to be sent; an empty object when it may go. */
export function validatePost(fields: PostFields): PostErrors {
  const errors: PostErrors = {};
  const text = fields.text.trim();
  const link = fields.link.trim();
  if (!text && !link && fields.photoCount === 0) errors.body = 'empty';
  if (chars(text) > POST_LIMITS.text) errors.text = 'too_long';
  if (link && !WEB_ADDRESS.test(link)) errors.link = 'invalid';
  else if (chars(link) > POST_LIMITS.link) errors.link = 'too_long';
  if (fields.photoCount > MAX_POST_PHOTOS) errors.photos = 'too_many';
  return errors;
}

export type NewPost = {
  /** The caller's member actor, or a page they manage. */
  actingAs: string;
  contentLanguage: ContentLanguage;
  text?: string | null;
  photoIds?: string[];
  link?: string | null;
  groupId?: string | null;
};

/** `held` waits for review and only its author sees it; `reason` says why. */
export type CreatedPost = { id: string; state: 'published' | 'held'; reason: string | null };

/** What an edit changes. Leave a field out to keep it; an empty text removes it. Photos and group stay. */
export type PostEdit = { text?: string | null; contentLanguage?: ContentLanguage | null };

/** An edit can hold the post for review; `reason` then says why. */
export type EditedPost = { state: 'published' | 'held'; reason: string | null };

/** An earlier text of a post, for moderators. `replacedAt` is when an edit replaced it. */
export type PostRevision = {
  revision: number;
  text: string | null;
  contentLanguage: string;
  replacedAt: string;
};

export type Post = {
  id: string;
  authorActorId: string;
  text: string | null;
  photoMediaIds: string[];
  linkUrl: string | null;
  /** The linked page's title, when the server has it. */
  linkTitle: string | null;
  groupId: string | null;
  contentLanguage: string;
  state: 'published' | 'held';
  subject: (SubjectRef & { preview: unknown }) | null;
  createdAt: string;
  /** Set once the post has been edited: show the Edited marker. */
  editedAt: string | null;
  /** The caller is the account behind it, so may edit or delete it. */
  mine: boolean;
  /** Comments the caller can see. */
  commentCount: number;
  reactions: ReactionCounts;
  myReaction: string | null;
};

/**
 * Who wrote a post or comment. `hidden` is a profile a moderator hid (no name
 * or picture); a null name that is not hidden is a member who set none.
 */
export type Author = {
  actorId: string;
  kind: 'member' | 'page';
  name: string | null;
  avatarMediaId: string | null;
  hidden: boolean;
};

/** The author columns get_post, list_comments and the timelines carry. */
export type AuthorRow = {
  author_kind: string | null;
  author_name: string | null;
  author_avatar_media_id: string | null;
  author_hidden?: boolean | null;
};

/** A post with its author, as the post screen and timelines show it. */
export type AuthoredPost = Post & { author: Author };

/** Reactions by kind, counting only those the caller can see. */
export type ReactionCounts = Record<string, number>;

/** What a reaction is on. */
export type ReactionTarget = { type: 'post' | 'comment'; id: string };

export type NewComment = {
  postId: string;
  text: string;
  /** The caller's member actor, or a page they manage. */
  actingAs: string;
};

/** `held` waits for review and only its author sees it; `reason` says why. */
export type CreatedComment = { id: string; state: 'published' | 'held'; reason: string | null };

export type Comment = {
  id: string;
  authorActorId: string;
  text: string;
  state: 'published' | 'held';
  createdAt: string;
  /** The caller is the account behind it, so may delete it. */
  mine: boolean;
  reactions: ReactionCounts;
  myReaction: string | null;
  author: Author;
};

/** A place to carry on the comment list from: the last row's time and id. */
export type CommentCursor = { at: string; id: string };

export type CommentPage = { items: Comment[]; next: CommentCursor | null };

export const COMMENT_PAGE_SIZE = 30;

/**
 * A post, or why it can't be shown: deleted or hidden (`gone`), or in a private
 * group. `shareable` is the server's word on sharing it outside the app: never
 * for a post in a private group.
 */
export type PostLookup =
  | { available: true; post: AuthoredPost; shareable: boolean }
  | { available: false; reason: 'private_group'; groupId: string }
  | { available: false; reason: 'gone' };

/** A post as get_post and the feed's timelines return it. */
export type PostRow = {
  post_id: string | null;
  author_actor_id: string | null;
  text: string | null;
  photo_media_ids: string[] | null;
  link_url: string | null;
  link_title?: string | null;
  group_id: string | null;
  content_language: string | null;
  state: string | null;
  subject_type: string | null;
  subject_id: string | null;
  subject_preview: unknown;
  created_at: string | null;
  edited_at: string | null;
  mine: boolean | null;
  comment_count: number | null;
  reaction_counts: unknown;
  my_reaction: string | null;
};

type CommentRow = AuthorRow & {
  comment_id: string | null;
  author_actor_id: string | null;
  text: string | null;
  state: string | null;
  created_at: string | null;
  mine: boolean | null;
  reaction_counts: unknown;
  my_reaction: string | null;
};

const GONE: PostLookup = { available: false, reason: 'gone' };

const state = (v: unknown): 'published' | 'held' => (v === 'held' ? 'held' : 'published');

function counts(v: unknown): ReactionCounts {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(
    Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'),
  );
}

const isSubjectType = (v: unknown): v is SubjectRef['type'] =>
  v === 'article' || v === 'event' || v === 'resource';

/** Publish a post. A repeat with the same `key` answers the first result and posts nothing. */
export async function createPost(
  client: Client,
  input: NewPost,
  key?: string,
): Promise<Result<CreatedPost>> {
  const res = await client.rpc('create_post', {
    acting_as: input.actingAs,
    content_language: input.contentLanguage,
    ...(input.text ? { text: input.text } : {}),
    ...(input.photoIds?.length ? { photo_ids: input.photoIds } : {}),
    ...(input.link ? { link: input.link } : {}),
    ...(input.groupId ? { group: input.groupId } : {}),
    ...(key ? { key } : {}),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  return ok({
    id: row?.post_id ?? '',
    state: row?.state === 'held' ? 'held' : 'published',
    reason: row?.reason ?? null,
  });
}

/** Edit the caller's own post. `not_found` when it isn't theirs; a blocked term is refused. */
export async function editPost(
  client: Client,
  postId: string,
  patch: PostEdit,
): Promise<Result<EditedPost>> {
  const res = await client.rpc('edit_post', {
    post: postId,
    ...(patch.text != null ? { text: patch.text } : {}),
    ...(patch.contentLanguage ? { content_language: patch.contentLanguage } : {}),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.post_id) return err('unknown');
  return ok({ state: state(row.state), reason: row.reason ?? null });
}

/** A post's earlier texts, oldest first. Moderators only: others get `forbidden`. */
export async function getRevisions(
  client: Client,
  postId: string,
): Promise<Result<PostRevision[]>> {
  const res = await client.rpc('get_revisions', { post: postId });
  if (!res.ok) return res;
  return ok(
    res.value.map((r) => ({
      revision: r.revision,
      text: r.text,
      contentLanguage: r.content_language,
      replacedAt: r.created_at,
    })),
  );
}

/** Delete the caller's own post. `not_found` when it isn't theirs. */
export async function deletePost(client: Client, postId: string): Promise<Result<null>> {
  const res = await client.rpc('delete_post', { post: postId });
  return res.ok ? ok(null) : res;
}

/** The post a row carries, or null for a malformed row. */
export function postFromRow(row: PostRow): Post | null {
  if (!row.post_id || !row.author_actor_id || !row.created_at) return null;
  return {
    id: row.post_id,
    authorActorId: row.author_actor_id,
    text: row.text,
    photoMediaIds: row.photo_media_ids ?? [],
    linkUrl: row.link_url,
    linkTitle: row.link_title ?? null,
    groupId: row.group_id,
    contentLanguage: row.content_language ?? 'en',
    state: state(row.state),
    subject:
      isSubjectType(row.subject_type) && row.subject_id
        ? { type: row.subject_type, id: row.subject_id, preview: row.subject_preview }
        : null,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    mine: row.mine ?? false,
    commentCount: row.comment_count ?? 0,
    reactions: counts(row.reaction_counts),
    myReaction: row.my_reaction ?? null,
  };
}

/** The author a row carries. */
export function authorFromRow(actorId: string, row: AuthorRow): Author {
  return {
    actorId,
    kind: row.author_kind === 'page' ? 'page' : 'member',
    name: row.author_name,
    avatarMediaId: row.author_avatar_media_id,
    hidden: row.author_hidden === true,
  };
}

export async function getPost(client: Client, postId: string): Promise<Result<PostLookup>> {
  const res = await client.rpc('get_post', { post: postId });
  if (!res.ok) return res;
  const row:
    (PostRow & AuthorRow & { unavailable: string | null; shareable?: boolean | null }) | undefined =
    res.value[0];
  if (row?.unavailable === 'private_group' && row.group_id) {
    return ok({ available: false, reason: 'private_group', groupId: row.group_id });
  }
  const post = row && !row.unavailable ? postFromRow(row) : null;
  if (!post || !row) return ok(GONE);
  return ok({
    available: true,
    post: { ...post, author: authorFromRow(post.authorActorId, row) },
    shareable: row.shareable === true,
  });
}

/**
 * The link to share a post outside the app. Asks the server each time, so a
 * caller can't skip the rule: `private_group` for a post in a private group
 * (even one the caller reads), `not_found` for one that is gone.
 */
export async function shareLink(client: Client, postId: string): Promise<Result<string>> {
  const res = await getPost(client, postId);
  if (!res.ok) return res;
  const found = res.value;
  if (!found.available) return err(found.reason === 'gone' ? 'not_found' : 'private_group');
  if (!found.shareable) return err('private_group');
  try {
    return ok(buildShareLink('post', found.post.id));
  } catch {
    // Not a post id a link can carry.
    return err('invalid');
  }
}

/** Comment on a post. A repeat with the same `key` answers the first result and adds nothing. */
export async function addComment(
  client: Client,
  input: NewComment,
  key?: string,
): Promise<Result<CreatedComment>> {
  const res = await client.rpc('add_comment', {
    post: input.postId,
    text: input.text,
    acting_as: input.actingAs,
    ...(key ? { key } : {}),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.comment_id) return err('unknown');
  return ok({ id: row.comment_id, state: state(row.state), reason: row.reason ?? null });
}

/** Delete the caller's own comment. `not_found` when it isn't theirs. */
export async function deleteComment(client: Client, commentId: string): Promise<Result<null>> {
  const res = await client.rpc('delete_comment', { comment: commentId });
  return res.ok ? ok(null) : res;
}

/** Comments the caller can see on a post, oldest first. `not_found` when the post isn't visible. */
export async function listComments(
  client: Client,
  postId: string,
  after?: CommentCursor | null,
  size = COMMENT_PAGE_SIZE,
): Promise<Result<CommentPage>> {
  const res = await client.rpc('list_comments', {
    post: postId,
    page_size: size,
    ...(after ? { cursor_at: after.at, cursor_id: after.id } : {}),
  });
  if (!res.ok) return res;
  const rows = res.value as CommentRow[];
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const last = rows[rows.length - 1];
  const items = rows.flatMap((r): Comment[] =>
    r.comment_id && r.author_actor_id && r.text !== null && r.created_at
      ? [
          {
            id: r.comment_id,
            authorActorId: r.author_actor_id,
            text: r.text,
            state: state(r.state),
            createdAt: r.created_at,
            mine: r.mine ?? false,
            reactions: counts(r.reaction_counts),
            myReaction: r.my_reaction ?? null,
            author: authorFromRow(r.author_actor_id, r),
          },
        ]
      : [],
  );
  return ok({
    items,
    next:
      rows.length === size && last?.created_at && last.comment_id
        ? { at: last.created_at, id: last.comment_id }
        : null,
  });
}

/** Set the caller's reaction on a post or comment, or clear it with null. */
export async function react(
  client: Client,
  target: ReactionTarget,
  kind: string | null,
): Promise<Result<null>> {
  const res = await client.rpc('react', {
    target_type: target.type,
    target_id: target.id,
    ...(kind ? { kind } : {}),
  });
  return res.ok ? ok(null) : res;
}

/** What a linked page says about itself, for the card under a post. */
export type LinkPreview = {
  url: string;
  title: string | null;
  imageUrl: string | null;
  siteName: string | null;
};

/** A preview fetched for the composer. */
export type UnfurledLink = LinkPreview & {
  /** The link as its title is kept: send this with the post, so the title is found. */
  address: string;
};

type UnfurlReply = {
  preview: { title: string | null; imageUrl: string | null; siteName: string | null };
  cached: boolean;
  /** Missing from a function deployed before it gave this. */
  url?: string;
};

// The page can't be previewed: the post goes without a preview.
const NO_PREVIEW = new Set([
  'timeout',
  'too_large',
  'blocked_address',
  'unreachable',
  'not_html',
  'invalid_url',
  'too_many_redirects',
  'network',
  'unknown',
  'forbidden',
]);

const count = (s: string, c: string) => s.split(c).length - 1;

/**
 * The first web link in a post's text, or null. Trailing punctuation is left
 * out, but a closing `)` stays when the link opened one (wiki/Foo_(bar)).
 */
export function firstLink(text: string | null | undefined): string | null {
  let found = /\bhttps?:\/\/[^\s<>"]+/i.exec(text ?? '')?.[0];
  while (found && /[.,;:!?)\]}'"]$/.test(found)) {
    if (found.endsWith(')') && count(found, '(') >= count(found, ')')) break;
    found = found.slice(0, -1);
  }
  return found || null;
}

const LOCAL_HOST = /(^|\.)(localhost|local|internal|lan|home\.arpa|localdomain)$/;

/**
 * An image link that is safe to load: https, no credentials, and a named
 * public-looking host. Local names and every IP-literal host are dropped.
 */
export function safeImageUrl(url: string | null | undefined): string | null {
  const authority = /^https:\/\/([^/?#\s]+)(?:[/?#]\S*)?$/.exec(url ?? '')?.[1];
  if (!authority || authority.includes('@') || authority.startsWith('[')) return null;
  const host = authority.replace(/:\d*$/, '').replace(/\.$/, '').toLowerCase();
  const last = host.split('.').pop() ?? '';
  // A numeric last label makes the host an IPv4 address (127.1, 0x7f.1).
  if (!host.includes('.') || LOCAL_HOST.test(host) || /^(\d+|0x[0-9a-f]*)$/.test(last)) return null;
  return url ?? null;
}

/**
 * The preview of a link, from the cache or fetched now. Null when the page has
 * nothing to show or can't be read (slow, huge, private): the post can still
 * be sent. Other refusals, such as `rate_limited`, come back as codes.
 */
export async function unfurlLink(
  client: Client,
  url: string,
): Promise<Result<UnfurledLink | null>> {
  const res = await client.invoke<UnfurlReply>('unfurl-link', { url });
  if (!res.ok) return NO_PREVIEW.has(res.code) ? ok(null) : res;
  const p = { ...res.value.preview, imageUrl: safeImageUrl(res.value.preview.imageUrl) };
  return p.title || p.imageUrl ? ok({ url, address: res.value.url ?? url, ...p }) : ok(null);
}

/** Catalog key of the plain-words note an author sees on their own content. */
export type ContentStatusKey = Extract<TKey, 'content.status.held'>;

/**
 * The note to show the author of a post or comment, or null for none: held
 * content waits for a check, or a moderator, before others see it. (Content
 * hidden after a flag is hidden from its author too, so it needs no note.)
 */
export function contentStatusKey(item: { state: 'published' | 'held' }): ContentStatusKey | null {
  return item.state === 'held' ? 'content.status.held' : null;
}

/** Catalog key of why a just-sent post waits, in plain words, or null when it is up. */
export function heldReasonKey(
  created: Pick<CreatedPost, 'state' | 'reason'>,
): Extract<TKey, 'errors.held_term' | 'errors.held_for_review'> | null {
  if (created.state !== 'held') return null;
  return created.reason === 'held_term' ? 'errors.held_term' : 'errors.held_for_review';
}

type Reacted = { reactions: ReactionCounts; myReaction: string | null };

/**
 * The heart: an item as it looks once the caller's like is cleared, when they
 * liked it, or set to `like` (replacing another kind of reaction, as the
 * server does). Screens show this at once and go back if `react` fails.
 */
export function withLikeToggled<T extends Reacted>(item: T): T {
  const reactions = { ...item.reactions };
  const mine = item.myReaction;
  if (mine) reactions[mine] = Math.max(0, (reactions[mine] ?? 0) - 1);
  if (mine === 'like') return { ...item, reactions, myReaction: null };
  reactions.like = (reactions.like ?? 0) + 1;
  return { ...item, reactions, myReaction: 'like' };
}
