// On the web the publisher's site refuses to be framed, so the app keeps the
// preview and opens the page in a new tab. The web build takes ArticlePage.web.
import { ok, type Client } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { openFromCard } from '@/post/cardTap';
import { PostDetail } from '@/post/PostDetail';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/post/ArticlePage', () => jest.requireActual('@/post/ArticlePage.web'));
// Not installed for the web: loading it there is a failure.
jest.mock('react-native-webview', () => {
  throw new Error('the web build loaded the web view');
});
jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  openExternal: jest.fn(async () => ({ ok: true, value: undefined })),
}));

const PREVIEW = {
  headline: 'Headline',
  teaser: 'Teaser',
  url: 'https://paper.example/1',
  published_at: '2026-12-10T12:00:00Z',
};
const POST = {
  post_id: 'p1',
  author_actor_id: 'page1',
  author_kind: 'page',
  author_name: 'Parish Paper',
  photo_media_ids: [],
  content_language: 'en',
  state: 'published',
  subject_type: 'article',
  subject_id: 's1',
  subject_preview: PREVIEW,
  created_at: '2026-12-10T11:00:00Z',
  comment_count: 0,
  reaction_counts: {},
  shareable: true,
};

test('a card tap shows the preview; Read article opens the page in a new tab', async () => {
  const client = {
    rpc: async (name: string) => ok(name === 'get_post' ? [POST] : []),
    view: async () => ok([]),
  } as unknown as Client;
  const nav = { onBack: jest.fn(), onOpenAuthor: jest.fn(), onDeleted: jest.fn() };
  openFromCard('p1');
  await render(<PostDetail client={client} postId="p1" {...nav} />);
  expect(await screen.findByText('Teaser')).toBeTruthy();
  expect(openExternal).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Read article'));
  expect(openExternal).toHaveBeenCalledWith('https://paper.example/1');
});

test('only ArticlePage.tsx loads the web view, and its web file does not', () => {
  const web = readFileSync(path.join(__dirname, '../src/post/ArticlePage.web.tsx'), 'utf8');
  expect(web).not.toMatch(/from 'react-native-webview'/);
});
