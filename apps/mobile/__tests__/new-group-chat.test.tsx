import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { sharedConversations } from '@kv/messaging';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { renderRouter, screen as routerScreen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { NewGroupChat } from '@/messages/NewGroupChat';

let mockClient: Client | null = null;
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const person = (id: string, name: string, kind = 'member') => ({
  actor_id: id,
  kind,
  name,
  avatar_media_id: null,
  followed_at: '2026-12-01T10:00:00.000Z',
});

function fakeClient({
  max = ok(3) as unknown,
  following = ok([
    person('b', 'Bea'),
    person('c', 'Cal'),
    person('d', 'Dee'),
    person('p', 'Fais Do-Do', 'page'),
  ]) as unknown,
  created = ok('g1') as unknown,
} = {}) {
  const rpc = jest.fn(async (name: string) =>
    name === 'group_chat_max'
      ? max
      : name === 'following'
        ? following
        : name === 'create_group_chat'
          ? created
          : // The server lists a group chat only after its first message.
            ['list_conversations', 'list_messages'].includes(name)
            ? ok([])
            : err('x'),
  );
  const view = jest.fn(async () =>
    ok([{ actor_id: 'me', kind: 'member', name: 'Me', avatar_media_id: null }]),
  );
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const realtime = { listen: () => () => undefined };
  return { client: { rpc, view, auth, realtime } as unknown as Client, rpc };
}

function show(client: Client | null, onCreated = jest.fn(), onCancel = jest.fn()) {
  return render(<NewGroupChat client={client} onCreated={onCreated} onCancel={onCancel} />);
}

const checked = (name: string) =>
  screen.getByRole('checkbox', { name }).props.accessibilityState.checked;

describe('NewGroupChat', () => {
  test('picks people I follow, names the chat and starts it', async () => {
    const { client, rpc } = fakeClient();
    const onCreated = jest.fn();
    const view = await show(client, onCreated);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Dee' }));
    expect(screen.queryByRole('checkbox', { name: 'Fais Do-Do' })).toBeNull();
    expect(
      screen.getByText('Up to 3 people, you included. You can add members you follow.'),
    ).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Chat name'), ' Supper ');
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('g1'));
    expect(rpc).toHaveBeenCalledWith('create_group_chat', {
      actor_ids: ['b', 'd'],
      title: 'Supper',
    });
  });

  test('stops picking at the limit', async () => {
    const { client } = fakeClient();
    await show(client);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Dee' }));
    expect(checked('Dee')).toBe(false);
    expect(screen.getByRole('checkbox', { name: 'Dee' }).props.accessibilityState.disabled).toBe(
      true,
    );
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Bea' }));
    expect(checked('Bea')).toBe(false);
  });

  test('needs a name and two people before it calls', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    expect(screen.getByText('Give the chat a name.')).toBeTruthy();
    expect(screen.getByText('Pick at least two people.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('create_group_chat', expect.anything());
  });

  test('counts the name in characters, so 80 emoji fit and 81 do not', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(screen.getByLabelText('Chat name'), '\u{1F990}'.repeat(81));
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    expect(screen.getByText('Keep the name to 80 characters or fewer.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Chat name'), '\u{1F990}'.repeat(80));
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('create_group_chat', {
        actor_ids: ['b', 'c'],
        title: '\u{1F990}'.repeat(80),
      }),
    );
  });

  test('shows the limit when the server refuses a chat too large', async () => {
    const { client } = fakeClient({ created: err('group_chat_too_large') });
    await show(client);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(screen.getByLabelText('Chat name'), 'Supper');
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    expect(
      await screen.findByText('A group chat can have up to 3 people, you included.'),
    ).toBeTruthy();
  });

  test('says so when I follow nobody, and retries a failed load', async () => {
    const empty = fakeClient({ following: ok([]) });
    await show(empty.client);
    expect(await screen.findByText('Follow members to add them to a group chat.')).toBeTruthy();
    const failing = fakeClient({ max: err('network') });
    await show(failing.client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(failing.rpc.mock.calls.filter(([n]) => n === 'group_chat_max')).toHaveLength(2);
  });

  test('Cancel leaves, and a build with no backend says so', async () => {
    const onCancel = jest.fn();
    await show(null, jest.fn(), onCancel);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  test('Cancel waits while creating, and a screen gone first adds and opens nothing', async () => {
    const { client, rpc } = fakeClient();
    const real = rpc.getMockImplementation()!;
    let answer: () => void = () => undefined;
    rpc.mockImplementation((name: string) =>
      name === 'create_group_chat' ? new Promise((r) => (answer = () => r(ok('g1')))) : real(name),
    );
    const store = sharedConversations(client);
    store.listen(jest.fn());
    const onCreated = jest.fn();
    const view = await show(client, onCreated);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(screen.getByLabelText('Chat name'), 'Supper');
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await view.unmount();
    await act(async () => answer());
    expect(onCreated).not.toHaveBeenCalled();
    expect(store.get().items).toEqual([]);
  });

  test('says someone picked is not taking messages, without saying who or why', async () => {
    const { client } = fakeClient({ created: err('not_accepting_messages') });
    await show(client);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(screen.getByLabelText('Chat name'), 'Supper');
    await fireEvent.press(screen.getByRole('button', { name: 'Start chat' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Someone you picked isn't taking messages from you. Remove people and try again.",
    );
  });
});

describe('routes', () => {
  const routes = (client: Client) => {
    mockClient = client;
    /* eslint-disable @typescript-eslint/no-require-imports */
    return {
      '(app)/(tabs)/messages': require('../app/(app)/(tabs)/messages').default,
      '(app)/group-chat/new': require('../app/(app)/group-chat/new').default,
      '(app)/conversation/[id]': () => <Text>thread</Text>,
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
  };

  test('the Messages tab opens the new group chat screen', async () => {
    const { client } = fakeClient();
    await renderRouter(routes(client), { initialUrl: '/messages' });
    await fireEvent.press(routerScreen.getByRole('button', { name: 'New group chat' }));
    expect(routerScreen).toHavePathname('/group-chat/new');
  });

  test('a new group chat opens its conversation', async () => {
    const { client } = fakeClient();
    await renderRouter(routes(client), { initialUrl: '/group-chat/new' });
    await fireEvent.press(await routerScreen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(routerScreen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(routerScreen.getByLabelText('Chat name'), 'Supper');
    await fireEvent.press(routerScreen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() => expect(routerScreen).toHavePathname('/conversation/g1'));
  });

  test('the new conversation shows its title and Leave before the server lists it', async () => {
    const { client } = fakeClient();
    mockClient = client;
    // In the app the tab bar's unread badge keeps the shared list live.
    sharedConversations(client).listen(jest.fn());
    await renderRouter(
      {
        ...routes(client),
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        '(app)/conversation/[id]': require('../app/(app)/conversation/[id]').default,
      },
      { initialUrl: '/group-chat/new' },
    );
    await fireEvent.press(await routerScreen.findByRole('checkbox', { name: 'Bea' }));
    await fireEvent.press(routerScreen.getByRole('checkbox', { name: 'Cal' }));
    await fireEvent.changeText(routerScreen.getByLabelText('Chat name'), 'Supper');
    await fireEvent.press(routerScreen.getByRole('button', { name: 'Start chat' }));
    expect(await routerScreen.findByRole('header', { name: 'Supper' })).toBeTruthy();
    expect(await routerScreen.findByRole('button', { name: 'Leave chat' })).toBeTruthy();
  });
});
