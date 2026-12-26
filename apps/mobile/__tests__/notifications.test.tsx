import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { clearChanges, hidingChanged, moment } from '@/changes';
import { clearAvatarCache } from '@/media/avatars';

const row = (id: string, type: string, params: Record<string, string>, subject: string) => ({
  notification_id: id,
  type,
  params,
  actor_id: 'a1',
  subject_type: null,
  subject_id: subject,
  seen_at: null,
  created_at: '2026-12-18T11:55:00Z',
});

const ROWS = [
  row('n5', 'event_cancelled', { event_id: 'e1', post_id: 'p2' }, 'e1'),
  row('n4', 'new_message', { conversation_id: 'v1', message_id: 'm1' }, 'v1'),
  row('n3', 'reply', { post_id: 'p1', comment_id: 'c1' }, 'p1'),
  row('n2', 'new_follower', {}, 'me'),
  row('n1', 'join_request', { group_id: 'g1', request_id: 'r1' }, 'g1'),
  row('n0', 'warning', {}, 's1'),
  row('n-1', 'join_answer', { group_id: 'g2', result: 'approved' }, 'g2'),
];

// The post a reply was about is gone: get_post finds nothing.
const mockClient = {
  rpc: async (name: string) =>
    name === 'list_notifications' ? ok(ROWS) : name === 'get_post' ? ok([]) : err('not_found'),
  view: async () => ok([{ actor_id: 'a1', kind: 'member', name: 'Ada Broussard' }]),
} as unknown as Client;

jest.mock('@/session', () => ({ getClient: () => mockClient }));

async function open() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Notifications = require('../app/(app)/notifications').default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Post = require('../app/(app)/post/[id]').default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Manage = require('../app/(app)/group/manage/[id]').default;
  const stub = (name: string) =>
    function Stub() {
      return <Text>{name}</Text>;
    };
  await renderRouter(
    {
      '(app)/notifications': Notifications,
      '(app)/home': stub('home'),
      '(app)/post/[id]': Post,
      '(app)/conversation/[id]': stub('conversation'),
      '(app)/actor/[id]': stub('profile'),
      '(app)/group/manage/[id]': Manage,
      '(app)/event/[id]': stub('event'),
      '(app)/community-rules': stub('rules'),
      '(app)/group/[id]': stub('group'),
    },
    { initialUrl: '/notifications' },
  );
  return screen.findAllByTestId('notification-row');
}

beforeEach(() => {
  clearAvatarCache();
  clearChanges();
});

test('the screen has its title and the list', async () => {
  await open();
  expect(screen.getByRole('header', { name: 'Notifications' })).toBeTruthy();
  expect(screen.getByText('Ada Broussard commented on your post')).toBeTruthy();
});

test('it has a Back button, to Home when it was opened from a push', async () => {
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(screen).toHavePathname('/home');
});

test('a reply about a post I can no longer see opens the post unavailable state', async () => {
  const rows = await open();
  await fireEvent.press(rows[2]!);
  expect(screen).toHavePathname('/post/p1');
  expect(await screen.findByText("This post isn't available")).toBeTruthy();
});

test('a join request for a group I can no longer manage shows that it is gone', async () => {
  const rows = await open();
  await fireEvent.press(rows[4]!);
  expect(screen).toHavePathname('/group/manage/g1');
  expect(await screen.findByText("We couldn't find that. It may have been removed.")).toBeTruthy();
});

test.each([
  [0, '/event/e1'],
  [1, '/conversation/v1'],
  [3, '/actor/a1'],
  [5, '/community-rules'],
  [6, '/group/g2'],
])('row %i opens %s', async (at, path) => {
  const rows = await open();
  await fireEvent.press(rows[at]!);
  expect(screen).toHavePathname(path);
});

test('notices about someone I just muted leave the open list', async () => {
  await open();
  await act(async () => hidingChanged('a1', { muting: true }, moment()));
  expect(screen.queryByText('Ada Broussard commented on your post')).toBeNull();
});
