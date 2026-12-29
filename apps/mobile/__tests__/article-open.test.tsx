// Which taps open an article's page at once: its card on Home and in News. A
// notification opens the post, and the page waits for Read article there.
import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent } from '@testing-library/react-native';
import { router, Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';

import HomeScreen from '../app/(app)/(tabs)/home';
import NewsScreen from '../app/(app)/(tabs)/news';
import NotificationsScreen from '../app/(app)/notifications';
import PostScreen from '../app/(app)/post/[id]';

const preview = {
  headline: 'Headline',
  url: 'https://paper.example/1',
  published_at: '2026-12-10T12:00:00Z',
};
const post = {
  post_id: 'p1',
  author_actor_id: 'page1',
  author_kind: 'page',
  author_name: 'Parish Paper',
  photo_media_ids: [],
  content_language: 'en',
  state: 'published',
  subject_type: 'article',
  subject_id: 's1',
  subject_preview: preview,
  created_at: '2026-12-10T11:00:00Z',
  comment_count: 0,
  reaction_counts: {},
};
const mockAnswers: Record<string, unknown[]> = {
  get_timeline: [post],
  get_post: [post],
  list_comments: [],
  list_articles: [{ article_id: 's1', source_key: 'x', post_id: 'p1', ...preview }],
  list_article_sections: [],
};
const mockClient = {
  rpc: async (name: string) => (mockAnswers[name] ? ok(mockAnswers[name]) : err('not_found')),
  view: async () => ok([]),
} as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));
jest.mock('@/push', () => ({ useAskForPush: () => undefined }));
// The list of notifications has its own tests: here, one that points at the post.
jest.mock('@kv/notifications/native', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    NotificationList: (p: { onOpen: (target: object) => void }) => (
      <Text onPress={() => p.onOpen({ kind: 'post', id: 'p1' })}>A comment for you</Text>
    ),
  };
});
jest.mock('react-native-webview', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { WebView: (p: { source: { uri: string } }) => <Text>{`page ${p.source.uri}`}</Text> };
});

const open = (initialUrl: string) =>
  renderRouter(
    {
      _layout: () => <Slot />,
      home: HomeScreen,
      news: NewsScreen,
      notifications: NotificationsScreen,
      'post/[id]': PostScreen,
    },
    { initialUrl },
  );

test.each([
  ['/home', 'feed-item'],
  ['/news', 'news-lead'],
])('from %s the card opens the page', async (from, card) => {
  await open(from);
  const tap = await screen.findByTestId(card);
  expect(screen.queryByText(/^page/)).toBeNull();
  await fireEvent.press(tap);
  expect(await screen.findByText('page https://paper.example/1')).toBeTruthy();
});

test('a notification opens the comments, not the page', async () => {
  await open('/notifications');
  await fireEvent.press(await screen.findByText('A comment for you'));
  expect(await screen.findByText('Read article')).toBeTruthy();
  expect(screen.queryByText(/^page/)).toBeNull();
});

test.each(['/post/p1', '/post/p1?read=1', '/post/p1?tapped=p1&page=1'])(
  'a link to %s opens the comments, not the page',
  async (link) => {
    await open(link);
    expect(await screen.findByText('Read article')).toBeTruthy();
    expect(screen.queryByText(/^page/)).toBeNull();
  },
);

test('a tap counts once: a link to the same post later waits for Read article', async () => {
  await open('/home');
  await fireEvent.press(await screen.findByTestId('feed-item'));
  await screen.findByText('page https://paper.example/1');
  await act(async () => router.replace('/news'));
  await act(async () => router.push('/post/p1?read=1'));
  expect(await screen.findByText('Read article')).toBeTruthy();
  expect(screen.queryByText(/^page/)).toBeNull();
});
