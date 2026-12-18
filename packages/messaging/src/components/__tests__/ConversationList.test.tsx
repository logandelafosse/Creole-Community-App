import { err, ok, type Client } from '@kv/kernel';
import { formatDate } from '@kv/localization';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { sharedConversations } from '../../index';
import { ConversationList } from '../../native';

const row = (id: string, name: string | null, unread: number, at: string, mine = false) => ({
  conversation_id: id,
  other_actor_id: `a-${id}`,
  other_name: name,
  other_avatar_media_id: null,
  last_message_id: `m-${id}`,
  last_sender_actor_id: mine ? 'me' : `a-${id}`,
  last_text: `Hello from ${id}`,
  last_at: at,
  unread_count: unread,
});

function fakeClient(list: () => unknown) {
  const rpc = jest.fn(async (name: string) => (name === 'list_conversations' ? list() : ok(null)));
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const client = { rpc, auth, realtime: { listen: () => () => undefined } } as unknown as Client;
  return { client, rpc };
}

const earlier = '2026-01-05T15:00:00.000Z';
const day = formatDate(new Date(earlier), 'monthDay');

describe('ConversationList', () => {
  test('lists conversations in the server order with unread markers, every row named', async () => {
    const { client } = fakeClient(() =>
      ok([row('c1', 'Rosa', 2, earlier), row('c2', null, 0, earlier, true)]),
    );
    const view = await render(<ConversationList client={client} onOpen={jest.fn()} />);
    const rows = await screen.findAllByTestId(/^conversation-/);
    expect(rows.map((r) => r.props.testID)).toEqual(['conversation-c1', 'conversation-c2']);
    expect(rows[0]?.props.accessibilityLabel).toBe(`Rosa, Hello from c1, ${day}, 2 unread`);
    // A hidden profile has no name; my own last message is marked as mine.
    expect(rows[1]?.props.accessibilityLabel).toBe(`Member, You: Hello from c2, ${day}`);
    expect(screen.getByTestId('unread-c1')).toHaveTextContent('2');
    expect(screen.queryByTestId('unread-c2')).toBeNull();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('lists a group chat by its title, marked as a group chat, and a closed one as closed', async () => {
    const group = (id: string, title: string, closed: boolean) => ({
      ...row(id, null, 0, earlier),
      kind: 'group_chat',
      other_actor_id: null,
      title,
      closed,
    });
    const { client } = fakeClient(() =>
      ok([group('g1', 'Supper plans', false), group('g2', 'Old trip', true)]),
    );
    await render(<ConversationList client={client} onOpen={jest.fn()} />);
    const rows = await screen.findAllByTestId(/^conversation-/);
    expect(rows[0]?.props.accessibilityLabel).toBe(
      `Supper plans, Group chat, Hello from g1, ${day}`,
    );
    expect(rows[1]?.props.accessibilityLabel).toBe(
      `Old trip, Group chat, Closed, Hello from g2, ${day}`,
    );
    expect(screen.getByText('Supper plans')).toBeTruthy();
  });

  test('shows a chat with no message yet with no line, and no "You:"', async () => {
    const { client } = fakeClient(() => ok([]));
    await render(<ConversationList client={client} onOpen={jest.fn()} />);
    const base = { closed: false, last: null, unreadCount: 0 } as const;
    await act(async () => {
      const store = sharedConversations(client);
      store.add({
        ...base,
        id: 'd9',
        kind: 'direct',
        other: { id: 'a', name: 'Rosa', avatarMediaId: null },
        title: null,
      });
      store.add({ ...base, id: 'g9', kind: 'group_chat', other: null, title: 'Supper' });
    });
    const rows = await screen.findAllByTestId(/^conversation-/);
    expect(rows.map((r) => r.props.accessibilityLabel)).toEqual(['Supper, Group chat', 'Rosa']);
  });

  test('opens a conversation by its id', async () => {
    const onOpen = jest.fn();
    const { client } = fakeClient(() => ok([row('c1', 'Rosa', 0, earlier)]));
    await render(<ConversationList client={client} onOpen={onOpen} />);
    await fireEvent.press(await screen.findByTestId('conversation-c1'));
    expect(onOpen).toHaveBeenCalledWith('c1');
  });

  test('says how to start one when there are none', async () => {
    const { client } = fakeClient(() => ok([]));
    await render(<ConversationList client={client} onOpen={jest.fn()} />);
    expect(await screen.findByText('No conversations yet')).toBeTruthy();
  });

  test('shows the error and reads again on retry', async () => {
    let fail = true;
    const { client } = fakeClient(() =>
      fail ? err('network') : ok([row('c1', 'Rosa', 0, earlier)]),
    );
    await render(<ConversationList client={client} onOpen={jest.fn()} />);
    expect(
      await screen.findByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('conversation-c1')).toBeTruthy());
  });

  test('without a client says it is not set up', async () => {
    await render(<ConversationList client={null} onOpen={jest.fn()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
