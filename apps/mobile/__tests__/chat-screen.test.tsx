import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { clearChanges, hidingChanged, moment } from '@/changes';
import { ChatScreen } from '@/messages/ChatScreen';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

function fakeClient(conversations: unknown[] = []) {
  const rpc = jest.fn(async (name: string) => {
    if (name === 'list_messages') {
      return ok([
        {
          message_id: 'm1',
          sender_actor_id: 'b1',
          text: 'Buy now',
          state: 'sent',
          created_at: '2026-01-05T15:00:00.000Z',
          mine: false,
        },
      ]);
    }
    if (name === 'list_conversations') return ok(conversations);
    if (['mark_read', 'report', 'leave_conversation'].includes(name)) return ok(null);
    return err('x');
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const realtime = { listen: () => () => undefined };
  const view = async () => ok([]);
  const client = { rpc, view, auth, realtime } as unknown as Client;
  return { client, rpc };
}

beforeEach(clearChanges);

test('reports a message through the report sheet', async () => {
  const { client, rpc } = fakeClient();
  await render(
    <>
      <ChatScreen
        client={client}
        conversationId="c1"
        onBack={jest.fn()}
        onLeft={jest.fn()}
        onOpenAuthor={jest.fn()}
      />
      <PortalHost />
    </>,
  );
  await fireEvent(await screen.findByTestId('message-m1'), 'longPress');
  await fireEvent.press(await screen.findByTestId('report-reason-spam'));
  await fireEvent.press(screen.getByTestId('report-send'));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'message',
      subject_id: 'm1',
      reason: 'spam',
    }),
  );
});

test('the back control leaves the conversation', async () => {
  const { client } = fakeClient();
  const onBack = jest.fn();
  await render(
    <ChatScreen
      client={client}
      conversationId="c1"
      onBack={onBack}
      onLeft={jest.fn()}
      onOpenAuthor={jest.fn()}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(onBack).toHaveBeenCalledTimes(1);
  expectAccessible(screen.toJSON() as never);
});

const group = {
  conversation_id: 'c1',
  kind: 'group_chat',
  title: 'Supper plans',
  closed: false,
  last_message_id: 'm1',
  last_sender_actor_id: 'b1',
  last_text: 'Buy now',
  last_at: '2026-01-05T15:00:00.000Z',
  unread_count: 0,
};

test('a group chat can be left from its header; a direct one cannot', async () => {
  const { client, rpc } = fakeClient([group]);
  const onLeft = jest.fn();
  await render(
    <>
      <ChatScreen
        client={client}
        conversationId="c1"
        onBack={jest.fn()}
        onLeft={onLeft}
        onOpenAuthor={jest.fn()}
      />
      <PortalHost />
    </>,
  );
  expect(await screen.findByRole('button', { name: "Who's in this chat" })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Leave chat' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(onLeft).toHaveBeenCalledTimes(1));
  expect(rpc).toHaveBeenCalledWith('leave_conversation', { conversation: 'c1' });

  const direct = fakeClient([{ ...group, kind: 'direct', other_actor_id: 'b1', title: null }]);
  await render(
    <ChatScreen
      client={direct.client}
      conversationId="c1"
      onBack={jest.fn()}
      onLeft={jest.fn()}
      onOpenAuthor={jest.fn()}
    />,
  );
  await screen.findByTestId('message-m1');
  expect(screen.queryByRole('button', { name: 'Leave chat' })).toBeNull();
  expect(screen.queryByRole('button', { name: "Who's in this chat" })).toBeNull();
});

test('an open group chat leaves out the messages of someone I just blocked', async () => {
  const { client } = fakeClient([group]);
  await render(
    <ChatScreen
      client={client}
      conversationId="c1"
      onBack={jest.fn()}
      onLeft={jest.fn()}
      onOpenAuthor={jest.fn()}
    />,
  );
  await screen.findByRole('button', { name: 'Leave chat' });
  expect(await screen.findByTestId('message-m1')).toBeTruthy();
  await act(async () => hidingChanged('b1', { blocking: true }, moment()));
  expect(screen.queryByTestId('message-m1')).toBeNull();
});
