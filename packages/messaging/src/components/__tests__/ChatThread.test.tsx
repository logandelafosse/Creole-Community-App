import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  Platform,
} from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { keyboardRoom, onPhone, PHONES } from '../../../../../tools/jest/keyboard-helpers';
import { MAX_MESSAGE, MESSAGE_PAGE, sharedConversations } from '../../index';
import { ChatThread } from '../../native';
import { when } from '../when';

// React Native loads each component the first time it is read. With a cold
// transform cache, as in CI, Babel compiles it then: several seconds, charged to
// whichever test renders first, which then ran past Jest's 5 s timeout. Reading
// them here pays that once while the file loads, where no per-test timeout runs.
void [
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  Platform,
];

const at = (n: number) => `2026-01-05T15:0${n}:00.000Z`;
const msg = (n: number, mine: boolean, text: string) => ({
  message_id: `m${n}`,
  sender_actor_id: mine ? 'me' : 'b1',
  text,
  state: 'sent',
  created_at: at(n),
  mine,
});

/** A fake client: list_messages gives `server` newest first; send answers as `sent` says. */
function fakeClient(sent: () => Promise<Result<unknown>> | Result<unknown> = () => ok('m9')) {
  const server = [msg(1, false, 'Good morning'), msg(2, true, "It's me")];
  let unread = 1;
  // Answers for list_messages before the server's own (say, a failure).
  const listAnswers: Result<unknown>[] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'list_conversations') {
      return ok([
        {
          conversation_id: 'c1',
          other_actor_id: 'b1',
          other_name: 'Rosa',
          last_message_id: 'm2',
          last_sender_actor_id: 'me',
          last_at: at(2),
          unread_count: unread,
        },
      ]);
    }
    if (name === 'list_messages') return listAnswers.shift() ?? ok([...server].reverse());
    if (name === 'mark_read') {
      unread = 0;
      return ok(null);
    }
    if (name === 'send') {
      const res = await sent();
      if (res.ok) server.push(msg(9, true, String(args.text)));
      return res;
    }
    return err('x');
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const client = { rpc, auth, realtime: { listen: () => () => undefined } } as unknown as Client;
  return { client, rpc, listAnswers };
}

/** A group chat: Rosa twice, a hidden member, then me. */
function groupClient(closed = false) {
  const row = (n: number, sender: string, text: string) => ({
    ...msg(n, sender === 'me', text),
    message_id: `g1m${n}`,
    sender_actor_id: sender,
  });
  const server = [
    row(1, 'b1', 'Supper at six?'),
    row(2, 'b1', 'At my place.'),
    row(3, 'c1', 'Count me in'),
    row(4, 'me', 'Me too.'),
  ];
  const rpc = jest.fn(async (name: string) => {
    if (name === 'list_conversations') {
      return ok([
        {
          conversation_id: 'g1',
          kind: 'group_chat',
          other_actor_id: null,
          title: 'Supper plans',
          closed,
          last_message_id: 'g1m4',
          last_sender_actor_id: 'me',
          last_at: at(4),
          unread_count: 0,
        },
      ]);
    }
    if (name === 'list_messages') return ok([...server].reverse());
    return name === 'mark_read' ? ok(null) : err('x');
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  return {
    client: { rpc, auth, realtime: { listen: () => () => undefined } } as unknown as Client,
    rpc,
  };
}

async function open(client: Client, onReport = jest.fn()) {
  const view = await render(<ChatThread client={client} conversationId="c1" onReport={onReport} />);
  await screen.findByTestId('message-m1');
  return view;
}

const composer = () => screen.getByTestId('chat-composer');
const sends = (rpc: jest.Mock) => rpc.mock.calls.filter((c) => c[0] === 'send');

describe('ChatThread', () => {
  describe('with the keyboard open', () => {
    afterEach(() => jest.restoreAllMocks());

    test.each(PHONES)('%s: the message box and Send move above it', async (os) => {
      onPhone(os);
      await open(fakeClient().client);
      expect(await keyboardRoom('chat-keyboard', os)).toBe(300);
    });

    test('a long message scrolls in its box, so Send stays in view', async () => {
      await open(fakeClient().client);
      expect(composer().props.className).toMatch(/\bmax-h-36\b/);
    });
  });

  test('marks the conversation read up to the newest message and clears its unread count', async () => {
    const { client, rpc } = fakeClient();
    const store = sharedConversations(client);
    const stop = store.listen(jest.fn());
    await waitFor(() => expect(store.get().items[0]?.unreadCount).toBe(1));
    await open(client);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('mark_read', { conversation: 'c1', up_to: 'm2' }),
    );
    await waitFor(() => expect(store.get().items[0]?.unreadCount).toBe(0));
    // The shared list reads again after the mark, so a read that raced it can't win.
    await waitFor(() =>
      expect(rpc.mock.calls.filter((c) => c[0] === 'list_conversations')).toHaveLength(2),
    );
    expect(await screen.findByRole('header', { name: 'Rosa' })).toBeTruthy();
    stop();
  });

  test('each message reads its author, text and time, and every control is named', async () => {
    const { client } = fakeClient();
    const view = await open(client);
    await waitFor(() =>
      expect(screen.getByTestId('message-m1').props.accessibilityLabel).toBe(
        `Rosa: Good morning. ${when(at(1))}`,
      ),
    );
    expect(screen.getByTestId('message-m2').props.accessibilityLabel).toBe(
      `You: It's me. ${when(at(2))}`,
    );
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test("others' messages can be reported by long press or the screen reader action", async () => {
    const onReport = jest.fn();
    const { client } = fakeClient();
    await open(client, onReport);
    await fireEvent(screen.getByTestId('message-m1'), 'longPress');
    expect(onReport).toHaveBeenCalledWith('m1');
    const theirs = screen.getByTestId('message-m1');
    expect(theirs.props.accessibilityRole).toBe('text');
    expect(theirs.props.accessibilityActions).toEqual([
      { name: 'report', label: 'Report message' },
    ]);
    await fireEvent(theirs, 'accessibilityAction', { nativeEvent: { actionName: 'report' } });
    expect(onReport).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('message-m2').props.accessibilityActions).toBeUndefined();
  });

  // #166: the web has neither long press for a keyboard nor screen-reader actions.
  test("on the web others' messages get a More button that reports; mine get none", async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      const onReport = jest.fn();
      const { client } = fakeClient();
      const view = await open(client, onReport);
      const more = screen.getByRole('button', { name: /^Report message from / });
      expect(screen.getAllByRole('button', { name: /^Report message from / })).toHaveLength(1);
      expect(screen.queryByTestId('message-m2-more')).toBeNull();
      await fireEvent.press(more);
      expect(onReport).toHaveBeenCalledWith('m1');
      expect(unlabeledControls(view.toJSON())).toEqual([]);
      expect(smallTouchTargets(view.toJSON())).toEqual([]);
    } finally {
      os.restore();
    }
  });

  test('on iOS and Android there is no More button; the long press and action stay', async () => {
    const { client } = fakeClient();
    await open(client);
    expect(screen.queryByTestId('message-m1-more')).toBeNull();
    expect(screen.getByTestId('message-m1').props.accessibilityActions).toHaveLength(1);
  });

  test('sends, clears the composer and shows the new message', async () => {
    const { client, rpc } = fakeClient();
    await open(client);
    await fireEvent.changeText(composer(), 'How are you?');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(rpc).toHaveBeenCalledWith('send', { conversation: 'c1', text: 'How are you?' });
    expect(await screen.findByTestId('message-m9')).toBeTruthy();
    expect(composer().props.value).toBe('');
  });

  test('a rate-limited send keeps the typed text and shows why', async () => {
    const { client } = fakeClient(() => err('rate_limited'));
    await open(client);
    await fireEvent.changeText(composer(), 'Hello again');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You've done that too many times for now. Please wait a while and try again.",
    );
    expect(composer().props.value).toBe('Hello again');
    expect(composer().props.editable).not.toBe(false);
  });

  test('a policy or block stops the composer with a plain message, keeping the text', async () => {
    const { client, rpc } = fakeClient(() => err('not_accepting_messages'));
    await open(client);
    await fireEvent.changeText(composer(), 'Hello?');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This member isn't taking messages from you.",
    );
    expect(composer().props.editable).toBe(false);
    expect(composer().props.value).toBe('Hello?');
    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton.props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => fireEvent.press(sendButton));
    expect(rpc.mock.calls.filter((c) => c[0] === 'send')).toHaveLength(1);
  });

  test('a double tap sends once', async () => {
    const { client, rpc } = fakeClient();
    await open(client);
    await fireEvent.changeText(composer(), 'Once');
    // Both taps land before React re-renders with Send disabled.
    const { onClick } = screen.getByTestId('chat-send').props;
    await act(async () => {
      onClick({ nativeEvent: {} });
      onClick({ nativeEvent: {} });
    });
    expect(await screen.findByTestId('message-m9')).toBeTruthy();
    expect(sends(rpc)).toHaveLength(1);
  });

  test('keeps text typed while a message was sending', async () => {
    let answer: (r: Result<unknown>) => void = () => undefined;
    const { client } = fakeClient(() => new Promise((r) => (answer = r)));
    await open(client);
    await fireEvent.changeText(composer(), 'First');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    await fireEvent.changeText(composer(), 'Second');
    await act(async () => answer(ok('m9')));
    await waitFor(() => expect(composer().props.value).toBe('Second'));
  });

  test('a network failure on send keeps the typed text and shows why', async () => {
    const { client } = fakeClient(() => err('network'));
    await open(client);
    await fireEvent.changeText(composer(), 'Still here');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(composer().props.value).toBe('Still here');
  });

  test('a failed reload after a send says so and offers to try again', async () => {
    const { client, listAnswers } = fakeClient();
    await open(client);
    await fireEvent.changeText(composer(), 'How are you?');
    listAnswers.push(err('network'));
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('message-m9')).toBeNull();
    await fireEvent.press(screen.getByTestId('chat-reload'));
    expect(await screen.findByTestId('message-m9')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('cannot send while the thread loads, nor after it fails to load', async () => {
    const { client, rpc, listAnswers } = fakeClient();
    listAnswers.push(err('network'));
    await render(<ChatThread client={client} conversationId="c1" onReport={jest.fn()} />);
    expect(composer().props.editable).toBe(false);
    expect(screen.getByTestId('chat-send').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(composer().props.editable).toBe(false);
    expect(rpc).not.toHaveBeenCalledWith('mark_read', expect.anything());
    expect(sends(rpc)).toHaveLength(0);
  });

  test('the composer takes at most the longest message the server allows', async () => {
    const { client } = fakeClient();
    await open(client);
    expect(composer().props.maxLength).toBe(MAX_MESSAGE);
  });

  test('a group chat names its title and each run of messages by its sender', async () => {
    const { client } = groupClient();
    const names = new Map([['b1', 'Rosa']]);
    const view = await render(
      <ChatThread
        client={client}
        conversationId="g1"
        onReport={jest.fn()}
        useNames={() => (id) => names.get(id) ?? null}
      />,
    );
    expect(await screen.findByRole('header', { name: 'Supper plans' })).toBeTruthy();
    // Rosa wrote two in a row: her name shows once, above the first. A hidden
    // profile reads as Member.
    expect(screen.getAllByText('Rosa')).toHaveLength(1);
    expect(screen.getByTestId('message-g1m1')).toHaveTextContent(/^Rosa/);
    expect(screen.getByTestId('message-g1m2')).not.toHaveTextContent(/^Rosa/);
    expect(screen.getByTestId('message-g1m3')).toHaveTextContent(/^Member/);
    expect(screen.getByTestId('message-g1m3').props.accessibilityLabel).toBe(
      `Member: Count me in. ${when(at(3))}`,
    );
    expect(screen.getByTestId('message-g1m4')).not.toHaveTextContent(/^You/);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
  });

  test('a closed group chat keeps its messages but takes no more', async () => {
    const { client } = groupClient(true);
    await render(<ChatThread client={client} conversationId="g1" onReport={jest.fn()} />);
    expect(await screen.findByText('This chat is closed. Everyone else has left.')).toBeTruthy();
    expect(screen.getByTestId('message-g1m1')).toBeTruthy();
    expect(composer().props.editable).toBe(false);
  });

  test('keeps the title and sender names while a leave takes the chat out of the list', async () => {
    const { client } = groupClient();
    await render(
      <ChatThread
        client={client}
        conversationId="g1"
        onReport={jest.fn()}
        useNames={() => (id) => (id === 'b1' ? 'Rosa' : null)}
      />,
    );
    expect(await screen.findByRole('header', { name: 'Supper plans' })).toBeTruthy();
    await act(async () => void sharedConversations(client).drop('g1'));
    expect(screen.getByRole('header', { name: 'Supper plans' })).toBeTruthy();
    expect(screen.getByTestId('message-g1m1')).toHaveTextContent(/^Rosa/);
  });

  test('leaves out messages of someone just blocked, in a group chat only', async () => {
    const thread = (c: Client, id: string, blocked: ReadonlySet<string>) => (
      <ChatThread client={c} conversationId={id} onReport={jest.fn()} blocked={blocked} />
    );
    const group = groupClient();
    const view = await render(thread(group.client, 'g1', new Set()));
    expect(await screen.findByTestId('message-g1m1')).toBeTruthy();
    await view.rerender(thread(group.client, 'g1', new Set(['b1'])));
    expect(screen.queryByTestId('message-g1m1')).toBeNull();
    expect(screen.getByTestId('message-g1m3')).toBeTruthy();
    await view.unmount();
    // A direct conversation keeps what was said.
    await render(thread(fakeClient().client, 'c1', new Set(['b1'])));
    expect(await screen.findByTestId('message-m1')).toBeTruthy();
  });

  test('when all that was loaded was theirs, earlier messages can still be loaded', async () => {
    const { client, rpc } = groupClient();
    const all = rpc.getMockImplementation()!;
    // A full page, so there may be earlier messages.
    const full = Array.from({ length: MESSAGE_PAGE }, (_, i) => ({
      ...msg(1, false, 'Good morning'),
      message_id: `p${i}`,
    }));
    let reads = 0;
    rpc.mockImplementation(async (name) =>
      name === 'list_messages' && reads++ === 0 ? ok(full) : all(name),
    );
    await render(
      <ChatThread
        client={client}
        conversationId="g1"
        onReport={jest.fn()}
        blocked={new Set(['b1'])}
      />,
    );
    await fireEvent.press(await screen.findByTestId('chat-earlier'));
    expect(await screen.findByTestId('message-g1m3')).toBeTruthy();
  });

  test('without a client says it is not set up', async () => {
    await render(<ChatThread client={null} conversationId="c1" onReport={jest.fn()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
