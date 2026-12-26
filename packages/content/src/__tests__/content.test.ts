import { err, ok, type Client } from '@kv/kernel';
import { t } from '@kv/localization';

import {
  addComment,
  contentStatusKey,
  CONTENT_LANGUAGE_KEYS,
  CONTENT_LANGUAGES,
  heldReasonKey,
  isContentLanguage,
  MAX_POST_PHOTOS,
  POST_LIMITS,
  validatePost,
  createPost,
  deleteComment,
  deletePost,
  editPost,
  firstLink,
  getPost,
  getRevisions,
  listComments,
  react,
  safeImageUrl,
  shareLink,
  unfurlLink,
} from '../index';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = {
  post_id: 'p1',
  author_actor_id: 'a1',
  author_kind: 'member',
  author_name: 'Ada',
  author_avatar_media_id: 'av1',
  author_hidden: false,
  text: 'Hello',
  photo_media_ids: ['m1'],
  link_url: null,
  group_id: null,
  content_language: 'en',
  state: 'published',
  subject_type: null,
  subject_id: null,
  subject_preview: null,
  created_at: '2026-12-16T10:00:00Z',
  edited_at: null,
  mine: true,
  unavailable: null,
  comment_count: 2,
  reaction_counts: { like: 3, love: 1 },
  my_reaction: 'like',
  shareable: true,
};

describe('createPost', () => {
  it('sends only the fields that are set', async () => {
    const { client, rpc } = fakeClient(ok([{ post_id: 'p1', state: 'published', reason: null }]));
    const res = await createPost(client, {
      actingAs: 'a1',
      contentLanguage: 'lou',
      text: 'Hello',
      photoIds: [],
      groupId: 'g1',
    });
    expect(rpc).toHaveBeenCalledWith('create_post', {
      acting_as: 'a1',
      content_language: 'lou',
      text: 'Hello',
      group: 'g1',
    });
    expect(res).toEqual(ok({ id: 'p1', state: 'published', reason: null }));
  });

  it('reports a held post and why', async () => {
    const { client } = fakeClient(ok([{ post_id: 'p2', state: 'held', reason: 'held_term' }]));
    await expect(
      createPost(client, { actingAs: 'a1', contentLanguage: 'en', photoIds: ['m1'] }),
    ).resolves.toEqual(ok({ id: 'p2', state: 'held', reason: 'held_term' }));
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('too_many_photos'));
    await expect(createPost(client, { actingAs: 'a1', contentLanguage: 'en' })).resolves.toEqual(
      err('too_many_photos'),
    );
  });
});

describe('deletePost', () => {
  it('calls delete_post with the post', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(deletePost(client, 'p1')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('delete_post', { post: 'p1' });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('not_found'));
    await expect(deletePost(client, 'p1')).resolves.toEqual(err('not_found'));
  });
});

describe('getPost', () => {
  it('shapes a visible post', async () => {
    const { client, rpc } = fakeClient(ok([row]));
    const res = await getPost(client, 'p1');
    expect(rpc).toHaveBeenCalledWith('get_post', { post: 'p1' });
    expect(res).toEqual(
      ok({
        available: true,
        post: {
          id: 'p1',
          authorActorId: 'a1',
          text: 'Hello',
          photoMediaIds: ['m1'],
          linkUrl: null,
          linkTitle: null,
          groupId: null,
          contentLanguage: 'en',
          state: 'published',
          subject: null,
          createdAt: '2026-12-16T10:00:00Z',
          editedAt: null,
          mine: true,
          commentCount: 2,
          reactions: { like: 3, love: 1 },
          myReaction: 'like',
          author: {
            actorId: 'a1',
            kind: 'member',
            name: 'Ada',
            avatarMediaId: 'av1',
            hidden: false,
          },
        },
        shareable: true,
      }),
    );
  });

  it("keeps a hidden author's kind with no name or picture, marked hidden", async () => {
    const hidden = {
      ...row,
      author_kind: 'page',
      author_name: null,
      author_avatar_media_id: null,
      author_hidden: true,
    };
    const { client } = fakeClient(ok([hidden]));
    const res = await getPost(client, 'p1');
    expect(res.ok && res.value.available && res.value.post.author).toEqual({
      actorId: 'a1',
      kind: 'page',
      name: null,
      avatarMediaId: null,
      hidden: true,
    });
  });

  it('tells a member with no name from a hidden one', async () => {
    const unnamed = { ...row, author_name: null };
    const { client } = fakeClient(ok([unnamed]));
    const res = await getPost(client, 'p1');
    expect(res.ok && res.value.available && res.value.post.author).toEqual({
      actorId: 'a1',
      kind: 'member',
      name: null,
      avatarMediaId: 'av1',
      hidden: false,
    });
  });

  it("keeps a subject post's subject", async () => {
    const preview = { title: 'Headline' };
    const { client } = fakeClient(
      ok([{ ...row, subject_type: 'article', subject_id: 's1', subject_preview: preview }]),
    );
    const res = await getPost(client, 'p1');
    expect(res.ok && res.value.available && res.value.post.subject).toEqual({
      type: 'article',
      id: 's1',
      preview,
    });
  });

  it('says a private-group post is unavailable, with the group', async () => {
    const empty = Object.fromEntries(Object.keys(row).map((k) => [k, null]));
    const { client } = fakeClient(ok([{ ...empty, group_id: 'g1', unavailable: 'private_group' }]));
    await expect(getPost(client, 'p1')).resolves.toEqual(
      ok({ available: false, reason: 'private_group', groupId: 'g1' }),
    );
  });

  it.each([[[{ ...row, unavailable: 'gone', post_id: null }]], [[]]])(
    'says gone for a deleted post or no row',
    async (rows) => {
      const { client } = fakeClient(ok(rows));
      await expect(getPost(client, 'p1')).resolves.toEqual(
        ok({ available: false, reason: 'gone' }),
      );
    },
  );
});

describe('shareLink', () => {
  const ID = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';

  it("gives the post's share link when the server says it may be shared", async () => {
    const { client, rpc } = fakeClient(ok([{ ...row, post_id: ID }]));
    await expect(shareLink(client, ID)).resolves.toEqual(ok(`https://links.nouzot.app/p/${ID}`));
    expect(rpc).toHaveBeenCalledWith('get_post', { post: ID });
  });

  it('refuses a post in a private group, even one the caller can read', async () => {
    const { client } = fakeClient(ok([{ ...row, post_id: ID, group_id: 'g1', shareable: false }]));
    await expect(shareLink(client, ID)).resolves.toEqual(err('private_group'));
  });

  it("refuses a private group's post the caller can't read", async () => {
    const { client } = fakeClient(
      ok([
        { ...row, post_id: null, group_id: 'g1', unavailable: 'private_group', shareable: null },
      ]),
    );
    await expect(shareLink(client, ID)).resolves.toEqual(err('private_group'));
  });

  it('refuses a post that is gone, or a row with no answer', async () => {
    const gone = { ...row, post_id: null, unavailable: 'gone', shareable: null };
    await expect(shareLink(fakeClient(ok([gone])).client, ID)).resolves.toEqual(err('not_found'));
    const silent = { ...row, post_id: ID, shareable: undefined };
    await expect(shareLink(fakeClient(ok([silent])).client, ID)).resolves.toEqual(
      err('private_group'),
    );
  });

  it('refuses an id a link cannot carry', async () => {
    const { client } = fakeClient(ok([{ ...row, post_id: 'not-a-uuid' }]));
    await expect(shareLink(client, 'not-a-uuid')).resolves.toEqual(err('invalid'));
  });

  it('passes on a failed read', async () => {
    await expect(shareLink(fakeClient(err('network')).client, ID)).resolves.toEqual(err('network'));
  });
});

describe('addComment', () => {
  it('sends the post, text and actor, and reports the state', async () => {
    const { client, rpc } = fakeClient(
      ok([{ comment_id: 'c1', state: 'published', reason: null }]),
    );
    await expect(addComment(client, { postId: 'p1', text: 'Hi', actingAs: 'a1' })).resolves.toEqual(
      ok({ id: 'c1', state: 'published', reason: null }),
    );
    expect(rpc).toHaveBeenCalledWith('add_comment', { post: 'p1', text: 'Hi', acting_as: 'a1' });
  });

  it('reports a held comment and why', async () => {
    const { client } = fakeClient(ok([{ comment_id: 'c2', state: 'held', reason: 'held_term' }]));
    await expect(addComment(client, { postId: 'p1', text: 'Hi', actingAs: 'a1' })).resolves.toEqual(
      ok({ id: 'c2', state: 'held', reason: 'held_term' }),
    );
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('not_found'));
    await expect(addComment(client, { postId: 'p1', text: 'Hi', actingAs: 'a1' })).resolves.toEqual(
      err('not_found'),
    );
  });

  it('is an error when no row comes back', async () => {
    const { client } = fakeClient(ok([]));
    await expect(addComment(client, { postId: 'p1', text: 'Hi', actingAs: 'a1' })).resolves.toEqual(
      err('unknown'),
    );
  });
});

describe('deleteComment', () => {
  it('calls delete_comment with the comment', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(deleteComment(client, 'c1')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('delete_comment', { comment: 'c1' });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('not_found'));
    await expect(deleteComment(client, 'c1')).resolves.toEqual(err('not_found'));
  });
});

describe('listComments', () => {
  const comment = {
    comment_id: 'c1',
    author_actor_id: 'a1',
    author_kind: 'page',
    author_name: 'Page One',
    author_avatar_media_id: null,
    author_hidden: false,
    text: 'Hi',
    state: 'published',
    created_at: '2026-12-16T10:00:00Z',
    mine: false,
    reaction_counts: { laugh: 1 },
    my_reaction: null,
  };
  const shaped = {
    id: 'c1',
    authorActorId: 'a1',
    text: 'Hi',
    state: 'published',
    createdAt: '2026-12-16T10:00:00Z',
    mine: false,
    reactions: { laugh: 1 },
    myReaction: null,
    author: { actorId: 'a1', kind: 'page', name: 'Page One', avatarMediaId: null, hidden: false },
  };

  it('shapes rows and gives no cursor on a short page', async () => {
    const { client, rpc } = fakeClient(ok([comment]));
    await expect(listComments(client, 'p1')).resolves.toEqual(ok({ items: [shaped], next: null }));
    expect(rpc).toHaveBeenCalledWith('list_comments', { post: 'p1', page_size: 30 });
  });

  it('carries on from a cursor and gives the next one on a full page', async () => {
    const second = { ...comment, comment_id: 'c2', state: 'held', reaction_counts: null };
    const { client, rpc } = fakeClient(ok([comment, second]));
    const res = await listComments(client, 'p1', { at: 't0', id: 'c0' }, 2);
    expect(rpc).toHaveBeenCalledWith('list_comments', {
      post: 'p1',
      page_size: 2,
      cursor_at: 't0',
      cursor_id: 'c0',
    });
    expect(res).toEqual(
      ok({
        items: [shaped, { ...shaped, id: 'c2', state: 'held', reactions: {} }],
        next: { at: '2026-12-16T10:00:00Z', id: 'c2' },
      }),
    );
  });

  it('takes the cursor from the last row the server sent, even a malformed one', async () => {
    const bad = { ...comment, comment_id: 'c3', text: null, created_at: '2026-12-16T11:00:00Z' };
    const { client } = fakeClient(ok([comment, bad]));
    await expect(listComments(client, 'p1', null, 2)).resolves.toEqual(
      ok({ items: [shaped], next: { at: '2026-12-16T11:00:00Z', id: 'c3' } }),
    );
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('not_found'));
    await expect(listComments(client, 'p1')).resolves.toEqual(err('not_found'));
  });
});

describe('react', () => {
  it('sets a reaction on a post or comment', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(react(client, { type: 'comment', id: 'c1' }, 'love')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('react', {
      target_type: 'comment',
      target_id: 'c1',
      kind: 'love',
    });
  });

  it('clears it with null', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(react(client, { type: 'post', id: 'p1' }, null)).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('react', { target_type: 'post', target_id: 'p1' });
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('rate_limited'));
    await expect(react(client, { type: 'post', id: 'p1' }, 'like')).resolves.toEqual(
      err('rate_limited'),
    );
  });
});

describe('editPost', () => {
  it('sends only the fields that change', async () => {
    const { client, rpc } = fakeClient(ok([{ post_id: 'p1', state: 'published', reason: null }]));
    await expect(editPost(client, 'p1', { text: 'Hello' })).resolves.toEqual(
      ok({ state: 'published', reason: null }),
    );
    expect(rpc).toHaveBeenCalledWith('edit_post', { post: 'p1', text: 'Hello' });
  });

  it('sends a language change and an emptied text', async () => {
    const { client, rpc } = fakeClient(ok([{ post_id: 'p1', state: 'published', reason: null }]));
    await editPost(client, 'p1', { text: '', contentLanguage: 'lou' });
    expect(rpc).toHaveBeenCalledWith('edit_post', {
      post: 'p1',
      text: '',
      content_language: 'lou',
    });
  });

  it('reports a held edit and why', async () => {
    const { client } = fakeClient(ok([{ post_id: 'p1', state: 'held', reason: 'held_term' }]));
    await expect(editPost(client, 'p1', { text: 'Hi' })).resolves.toEqual(
      ok({ state: 'held', reason: 'held_term' }),
    );
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('blocked_term'));
    await expect(editPost(client, 'p1', { text: 'Hi' })).resolves.toEqual(err('blocked_term'));
  });

  it('is an error when no row comes back', async () => {
    const { client } = fakeClient(ok([]));
    await expect(editPost(client, 'p1', { text: 'Hi' })).resolves.toEqual(err('unknown'));
  });
});

describe('getPost edited marker', () => {
  it('carries the edited time', async () => {
    const { client } = fakeClient(ok([{ ...row, edited_at: '2026-12-16T11:00:00Z' }]));
    const res = await getPost(client, 'p1');
    expect(res.ok && res.value.available && res.value.post.editedAt).toBe('2026-12-16T11:00:00Z');
  });
});

describe('getRevisions', () => {
  it('shapes the revisions, oldest first', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { revision: 1, text: 'Helo', content_language: 'en', created_at: '2026-12-16T11:00:00Z' },
        { revision: 2, text: null, content_language: 'en', created_at: '2026-12-16T12:00:00Z' },
      ]),
    );
    await expect(getRevisions(client, 'p1')).resolves.toEqual(
      ok([
        { revision: 1, text: 'Helo', contentLanguage: 'en', replacedAt: '2026-12-16T11:00:00Z' },
        { revision: 2, text: null, contentLanguage: 'en', replacedAt: '2026-12-16T12:00:00Z' },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('get_revisions', { post: 'p1' });
  });

  it('passes refusals through', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(getRevisions(client, 'p1')).resolves.toEqual(err('forbidden'));
  });
});

describe('link previews', () => {
  const preview = {
    title: 'Gumbo night',
    imageUrl: 'https://example.com/g.jpg',
    siteName: 'Example',
  };
  const invoking = (result: unknown) => {
    const invoke = jest.fn(async () => result);
    return { client: { invoke } as unknown as Client, invoke };
  };

  it('asks unfurl-link for the preview of a link', async () => {
    const { client, invoke } = invoking(ok({ preview, cached: false }));
    await expect(unfurlLink(client, 'https://example.com/a')).resolves.toEqual(
      ok({ url: 'https://example.com/a', address: 'https://example.com/a', ...preview }),
    );
    expect(invoke).toHaveBeenCalledWith('unfurl-link', { url: 'https://example.com/a' });
  });

  it('gives the address the title is kept under', async () => {
    const { client } = invoking(ok({ preview, cached: true, url: 'https://example.com/' }));
    const res = await unfurlLink(client, 'https://Example.com');
    expect(res.ok && res.value).toMatchObject({
      url: 'https://Example.com',
      address: 'https://example.com/',
    });
  });

  it('gives no preview when the page has nothing to show', async () => {
    const { client } = invoking(
      ok({ preview: { title: null, imageUrl: null, siteName: 'Example' }, cached: true }),
    );
    await expect(unfurlLink(client, 'https://example.com/a')).resolves.toEqual(ok(null));
  });

  it.each([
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
  ])('gives no preview on %s, so the post can still be sent', async (code) => {
    const { client } = invoking(err(code));
    await expect(unfurlLink(client, 'https://example.com/a')).resolves.toEqual(ok(null));
  });

  it.each([
    'https://localhost/g.jpg',
    'https://cdn.localhost/g.jpg',
    'https://printer.local/g.jpg',
    'https://metadata.google.internal/g.jpg',
    'https://127.0.0.1/g.jpg',
    'https://[::1]/g.jpg',
    'https://user@example.com/g.jpg',
    'http://example.com/g.jpg',
    'javascript:alert(1)',
  ])('drops an image at %s', async (imageUrl) => {
    const { client } = invoking(ok({ preview: { ...preview, imageUrl }, cached: true }));
    await expect(unfurlLink(client, 'https://example.com/a')).resolves.toEqual(
      ok({
        url: 'https://example.com/a',
        address: 'https://example.com/a',
        ...preview,
        imageUrl: null,
      }),
    );
    expect(safeImageUrl(imageUrl)).toBeNull();
  });

  it('keeps an https image on a named host', () => {
    expect(safeImageUrl('https://cdn.example.com/g.jpg')).toBe('https://cdn.example.com/g.jpg');
    expect(safeImageUrl(null)).toBeNull();
  });

  it('passes other refusals through', async () => {
    const { client } = invoking(err('rate_limited'));
    await expect(unfurlLink(client, 'https://example.com/a')).resolves.toEqual(err('rate_limited'));
  });

  it('finds the first web link in a post', () => {
    expect(firstLink('See (https://example.com/a?b=1). And http://other.example')).toBe(
      'https://example.com/a?b=1',
    );
    expect(firstLink('Read https://en.wikipedia.org/wiki/Foo_(bar).')).toBe(
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    );
    expect(firstLink('(see https://en.wikipedia.org/wiki/Foo_(bar))')).toBe(
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    );
    expect(firstLink('no link here, just ftp://example.com')).toBeNull();
    expect(firstLink(null)).toBeNull();
  });
});

describe('contentStatusKey', () => {
  it('tells the author that held content waits for a check', () => {
    expect(contentStatusKey({ state: 'held' })).toBe('content.status.held');
  });

  it('shows nothing for published content', () => {
    expect(contentStatusKey({ state: 'published' })).toBeNull();
  });
});

describe('validatePost', () => {
  const fields = { text: '', link: '', photoCount: 0 };

  it('needs text, a photo or a link', () => {
    expect(validatePost(fields)).toEqual({ body: 'empty' });
    expect(validatePost({ ...fields, text: '   \n ' })).toEqual({ body: 'empty' });
    expect(validatePost({ ...fields, text: 'Hello' })).toEqual({});
    expect(validatePost({ ...fields, photoCount: 1 })).toEqual({});
    expect(validatePost({ ...fields, link: 'https://example.com' })).toEqual({});
  });

  it('counts text as the server does, after trimming', () => {
    const max = POST_LIMITS.text;
    expect(validatePost({ ...fields, text: ` ${'a'.repeat(max)} ` })).toEqual({});
    expect(validatePost({ ...fields, text: 'a'.repeat(max + 1) })).toEqual({ text: 'too_long' });
    // An accented letter or an emoji is one character.
    expect(validatePost({ ...fields, text: 'é'.repeat(max) })).toEqual({});
    expect(validatePost({ ...fields, text: '🎻'.repeat(max) })).toEqual({});
  });

  it('takes only a full http or https address as a link', () => {
    expect(validatePost({ ...fields, text: 'Hi', link: 'example.com' })).toEqual({
      link: 'invalid',
    });
    expect(validatePost({ ...fields, text: 'Hi', link: 'https://a b' })).toEqual({
      link: 'invalid',
    });
    expect(validatePost({ ...fields, link: ' http://example.com/x ' })).toEqual({});
    const long = `https://example.com/${'a'.repeat(POST_LIMITS.link)}`;
    expect(validatePost({ ...fields, link: long })).toEqual({ link: 'too_long' });
  });

  it('allows up to the configured number of photos', () => {
    expect(MAX_POST_PHOTOS).toBe(4);
    expect(validatePost({ ...fields, photoCount: MAX_POST_PHOTOS })).toEqual({});
    expect(validatePost({ ...fields, photoCount: MAX_POST_PHOTOS + 1 })).toEqual({
      photos: 'too_many',
    });
  });
});

describe('content languages', () => {
  it('lists the tags a post may carry', () => {
    expect(CONTENT_LANGUAGES).toEqual(['en', 'fr', 'lou', 'es']);
    expect(['en', 'fr', 'lou', 'es', 'xx', null].map(isContentLanguage)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('names every one of them', () => {
    expect(CONTENT_LANGUAGES.map((code) => t(CONTENT_LANGUAGE_KEYS[code]))).toEqual([
      'English',
      'French',
      'Kouri-Vini',
      'Spanish',
    ]);
  });
});

describe('heldReasonKey', () => {
  it('says in plain words why a post waits', () => {
    expect(heldReasonKey({ state: 'held', reason: 'held_term' })).toBe('errors.held_term');
    expect(heldReasonKey({ state: 'held', reason: 'held_for_review' })).toBe(
      'errors.held_for_review',
    );
    // A reason this build doesn't know still gets the plain note.
    expect(heldReasonKey({ state: 'held', reason: 'new_reason' })).toBe('errors.held_for_review');
    expect(heldReasonKey({ state: 'held', reason: null })).toBe('errors.held_for_review');
    expect(heldReasonKey({ state: 'published', reason: null })).toBeNull();
  });
});
