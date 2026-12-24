// Every screen that shows posts passes a photo's shape on, so none goes back to cropping.
import { ok, type Client } from '@kv/kernel';
import { configure, render, screen } from '@testing-library/react-native';
import { StyleSheet, type ImageStyle } from 'react-native';

import { ProfilePosts } from '@/actor/ProfilePosts';
import { HomeFeed } from '@/feed/HomeFeed';
import { clearAvatarCache } from '@/media/avatars';
import { clearPostPhotoCache } from '@/media/postPhotos';
import { PostDetail } from '@/post/PostDetail';

// A post's parts are hidden from screen readers (it speaks as one).
configure({ defaultIncludeHiddenElements: true });

const SIZES: Record<string, [number, number]> = { tall: [810, 1080], wide: [1080, 540] };

function fakeClient(photos: string[]) {
  const post = {
    post_id: 'p1',
    author_actor_id: 'a1',
    author_kind: 'member',
    author_name: 'Rosa Fontenot',
    author_avatar_media_id: null,
    text: 'From the porch',
    photo_media_ids: photos,
    link_url: null,
    group_id: null,
    content_language: 'en',
    state: 'published',
    subject_type: null,
    subject_id: null,
    subject_preview: null,
    created_at: '2026-12-10T11:00:00Z',
    edited_at: null,
    mine: false,
    comment_count: 0,
    reaction_counts: {},
    my_reaction: null,
    next_cursor: null,
    unavailable: null,
    shareable: true,
  };
  const view = async (name: string, build?: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = { in: (_c: string, v: string[]) => ((ids = v), q), limit: () => q };
    build?.(q);
    if (name !== 'media_view') return ok([]);
    return ok(
      ids.map((id) => ({
        media_id: id,
        purpose: 'post',
        bucket: 'media',
        path: `p/${id}`,
        width: SIZES[id]?.[0],
        height: SIZES[id]?.[1],
      })),
    );
  };
  const rpc = async (name: string) => ok(name === 'list_comments' ? [] : [post]);
  const storage = {
    signedUrls: async (_b: string, paths: string[]) => ok(paths.map((p) => `https://signed/${p}`)),
    publicUrl: (_b: string, path: string) => `https://cdn/${path}`,
  };
  return { rpc, view, storage } as unknown as Client;
}

const frame = async (id: string) => {
  const photo = await screen.findByTestId(`feed-item-photo-${id}`);
  const { aspectRatio, width } = StyleSheet.flatten(photo.props.style) as ImageStyle;
  return [aspectRatio, width];
};

beforeEach(() => {
  clearAvatarCache();
  clearPostPhotoCache();
});

describe('photo frames', () => {
  test('Home shows a tall photo in its own shape', async () => {
    const nav = {
      onCompose: jest.fn(),
      onOpenPost: jest.fn(),
      onOpenAuthor: jest.fn(),
      onFindPeople: jest.fn(),
      onEvents: jest.fn(),
    };
    await render(<HomeFeed client={fakeClient(['tall'])} {...nav} />);
    expect(await frame('tall')).toEqual([0.75, '100%']);
  });

  test("a profile's and a group's posts do too", async () => {
    await render(<ProfilePosts client={fakeClient(['tall'])} id="a1" onOpenPost={jest.fn()} />);
    expect(await frame('tall')).toEqual([0.75, '100%']);
  });

  test("the post's own screen shows several photos whole", async () => {
    const nav = { onBack: jest.fn(), onOpenAuthor: jest.fn(), onDeleted: jest.fn() };
    await render(<PostDetail client={fakeClient(['tall', 'wide'])} postId="p1" {...nav} />);
    expect(await frame('tall')).toEqual([0.75, '100%']);
    expect(await frame('wide')).toEqual([2, '100%']);
  });
});
