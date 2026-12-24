import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { sharedConversations } from '../../index';
import { LeaveConversationButton } from '../../native';

const group = {
  conversation_id: 'g1',
  kind: 'group_chat',
  other_actor_id: null,
  other_name: null,
  other_avatar_media_id: null,
  last_message_id: 'm1',
  last_sender_actor_id: 'b1',
  last_text: 'Supper at six?',
  last_at: '2026-01-05T15:00:00.000Z',
  unread_count: 0,
  title: 'Supper plans',
  closed: false,
};

function fakeClient(left: Result<unknown> = ok(null)) {
  let gone = false;
  const rpc = jest.fn(async (name: string) => {
    if (name === 'list_conversations') return ok(gone ? [] : [group]);
    if (name !== 'leave_conversation') return err('x');
    gone = left.ok;
    return left;
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const client = { rpc, auth, realtime: { listen: () => () => undefined } } as unknown as Client;
  return { client, rpc };
}

/** The shared list, loaded with the group chat. */
async function listed(client: Client) {
  const store = sharedConversations(client);
  store.listen(jest.fn());
  await waitFor(() => expect(store.get().items.map((c) => c.id)).toEqual(['g1']));
  return store;
}

const show = (client: Client | null, onLeft = jest.fn()) =>
  render(
    <>
      <LeaveConversationButton client={client} conversationId="g1" onLeft={onLeft} />
      <PortalHost />
    </>,
  );

describe('LeaveConversationButton', () => {
  test('asks first, then leaves, drops the chat from my list and reports it', async () => {
    const { client, rpc } = fakeClient();
    const store = await listed(client);
    const onLeft = jest.fn();
    const view = await show(client, onLeft);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave chat' }));
    expect(rpc).not.toHaveBeenCalledWith('leave_conversation', expect.anything());
    // In a sheet over the screen, so the chat's header keeps its room.
    expect(screen.getByRole('header', { name: 'Leave chat' })).toBeTruthy();
    expect(screen.getByText("Leave this chat? You won't see its messages anymore.")).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(onLeft).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith('leave_conversation', { conversation: 'g1' });
    expect(store.get().items).toEqual([]);
  });

  test('Stay keeps me in the chat', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave chat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('button', { name: 'Leave' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave chat' })).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('leave_conversation', expect.anything());
  });

  test('a failed leave puts the chat back in my list and shows why', async () => {
    const { client } = fakeClient(err('network'));
    const store = await listed(client);
    const onLeft = jest.fn();
    await show(client, onLeft);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave chat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Leave' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onLeft).not.toHaveBeenCalled();
    expect(store.get().items.map((c) => c.id)).toEqual(['g1']);
    // The question stays, so it can be tried again.
    expect(screen.getByRole('button', { name: 'Leave' })).toBeTruthy();
  });

  test('a leave that ends after the screen is gone reports nothing', async () => {
    const { client, rpc } = fakeClient();
    const real = rpc.getMockImplementation()!;
    let release: () => void = () => undefined;
    rpc.mockImplementation((name: string) =>
      name === 'leave_conversation'
        ? new Promise((r) => (release = () => r(real(name))))
        : real(name),
    );
    const onLeft = jest.fn();
    const view = await show(client, onLeft);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave chat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Leave' }));
    await view.unmount();
    await act(async () => release());
    expect(onLeft).not.toHaveBeenCalled();
  });

  test('without a client it is disabled', async () => {
    await show(null);
    expect(screen.getByRole('button', { name: 'Leave chat' })).toBeDisabled();
  });
});
