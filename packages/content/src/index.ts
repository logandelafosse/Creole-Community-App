// Content: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Posts (K45). The server decides who sees a post; this file calls the api
// functions and shapes their rows.
import { ok, type Client, type Result, type SubjectRef } from '@kv/kernel';

export type ContentLanguage = 'en' | 'fr' | 'lou';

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

export type Post = {
  id: string;
  authorActorId: string;
  text: string | null;
  photoMediaIds: string[];
  linkUrl: string | null;
  groupId: string | null;
  contentLanguage: string;
  state: 'published' | 'held';
  subject: (SubjectRef & { preview: unknown }) | null;
  createdAt: string;
  editedAt: string | null;
  /** The caller is the account behind it, so may delete it. */
  mine: boolean;
};

/** A post, or why it can't be shown: deleted or hidden (`gone`), or in a private group. */
export type PostLookup =
  | { available: true; post: Post }
  | { available: false; reason: 'private_group'; groupId: string }
  | { available: false; reason: 'gone' };

type PostRow = {
  post_id: string | null;
  author_actor_id: string | null;
  text: string | null;
  photo_media_ids: string[] | null;
  link_url: string | null;
  group_id: string | null;
  content_language: string | null;
  state: string | null;
  subject_type: string | null;
  subject_id: string | null;
  subject_preview: unknown;
  created_at: string | null;
  edited_at: string | null;
  mine: boolean | null;
  unavailable: string | null;
};

const GONE: PostLookup = { available: false, reason: 'gone' };

const isSubjectType = (v: unknown): v is SubjectRef['type'] =>
  v === 'article' || v === 'event' || v === 'resource';

export async function createPost(client: Client, input: NewPost): Promise<Result<CreatedPost>> {
  const res = await client.rpc('create_post', {
    acting_as: input.actingAs,
    content_language: input.contentLanguage,
    ...(input.text ? { text: input.text } : {}),
    ...(input.photoIds?.length ? { photo_ids: input.photoIds } : {}),
    ...(input.link ? { link: input.link } : {}),
    ...(input.groupId ? { group: input.groupId } : {}),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  return ok({
    id: row?.post_id ?? '',
    state: row?.state === 'held' ? 'held' : 'published',
    reason: row?.reason ?? null,
  });
}

/** Delete the caller's own post. `not_found` when it isn't theirs. */
export async function deletePost(client: Client, postId: string): Promise<Result<null>> {
  const res = await client.rpc('delete_post', { post: postId });
  return res.ok ? ok(null) : res;
}

export async function getPost(client: Client, postId: string): Promise<Result<PostLookup>> {
  const res = await client.rpc('get_post', { post: postId });
  if (!res.ok) return res;
  const row: PostRow | undefined = res.value[0];
  if (row?.unavailable === 'private_group' && row.group_id) {
    return ok({ available: false, reason: 'private_group', groupId: row.group_id });
  }
  if (!row || row.unavailable || !row.post_id || !row.author_actor_id || !row.created_at) {
    return ok(GONE);
  }
  return ok({
    available: true,
    post: {
      id: row.post_id,
      authorActorId: row.author_actor_id,
      text: row.text,
      photoMediaIds: row.photo_media_ids ?? [],
      linkUrl: row.link_url,
      groupId: row.group_id,
      contentLanguage: row.content_language ?? 'en',
      state: row.state === 'held' ? 'held' : 'published',
      subject:
        isSubjectType(row.subject_type) && row.subject_id
          ? { type: row.subject_type, id: row.subject_id, preview: row.subject_preview }
          : null,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      mine: row.mine ?? false,
    },
  });
}
