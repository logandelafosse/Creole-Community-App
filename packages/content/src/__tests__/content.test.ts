import { err, ok, type Client } from '@kv/kernel';

import { createPost, deletePost, getPost } from '../index';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = {
  post_id: 'p1',
  author_actor_id: 'a1',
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
          groupId: null,
          contentLanguage: 'en',
          state: 'published',
          subject: null,
          createdAt: '2026-12-16T10:00:00Z',
          editedAt: null,
          mine: true,
        },
      }),
    );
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
