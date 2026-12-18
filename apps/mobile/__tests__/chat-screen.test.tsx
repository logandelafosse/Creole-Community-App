import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ChatScreen } from '@/messages/ChatScreen';

function fakeClient() {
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
    if (name === 'list_conversations') return ok([]);
    if (name === 'mark_read' || name === 'report') return ok(null);
    return err('x');
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const client = { rpc, auth, realtime: { listen: () => () => undefined } } as unknown as Client;
  return { client, rpc };
}

test('reports a message through the report sheet', async () => {
  const { client, rpc } = fakeClient();
  await render(
    <>
      <ChatScreen client={client} conversationId="c1" onBack={jest.fn()} />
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
  await render(<ChatScreen client={client} conversationId="c1" onBack={onBack} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(onBack).toHaveBeenCalledTimes(1);
});
