// A message sent again after its answer was lost: the same key while it is the
// same message, a new one once the words are typed again.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { deferred } from '../../../../../tools/jest/deferred';
import { ChatThread } from '../../native';

let mockIds = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `key-${++mockIds}` }));

function fakeClient(...answers: (Result<unknown> | Promise<Result<unknown>>)[]) {
  const sent: Record<string, unknown>[] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    if (name !== 'send') return ok([]);
    sent.push(args);
    return answers.shift() ?? err('unexpected');
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  };
  const realtime = { listen: () => () => undefined };
  return { client: { rpc, auth, realtime } as unknown as Client, sent };
}

const composer = () => screen.getByTestId('chat-composer');
const send = () => fireEvent.press(screen.getByRole('button', { name: 'Send' }));
async function open(client: Client) {
  const view = await render(
    <ChatThread client={client} conversationId="c1" onReport={() => undefined} />,
  );
  await waitFor(() => expect(composer().props.editable).toBe(true));
  return view;
}

beforeEach(() => {
  mockIds = 0;
});

test('pressing Send again after a lost answer sends the same key, and clears the box', async () => {
  const { client, sent } = fakeClient(err('timeout'), ok('m1'));
  await open(client);
  await fireEvent.changeText(composer(), 'ok');
  await send();
  expect(await screen.findByText('This is taking too long. Please try again.')).toBeTruthy();
  expect(composer().props.value).toBe('ok');
  await send();
  await waitFor(() => expect(composer().props.value).toBe(''));
  expect(sent.map((s) => s.key)).toEqual(['key-1', 'key-1']);
});

test('the same words typed again are a new message', async () => {
  const { client, sent } = fakeClient(err('timeout'), ok('m1'));
  await open(client);
  await fireEvent.changeText(composer(), 'ok');
  await send();
  await screen.findByText('This is taking too long. Please try again.');
  await fireEvent.changeText(composer(), '');
  await fireEvent.changeText(composer(), 'ok');
  await send();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent.map((s) => s.key)).toEqual(['key-1', 'key-2']);
});

test('the box stays open for typing while a message goes out, and a lost one keeps what was typed', async () => {
  const answer = deferred<Result<unknown>>();
  const { client } = fakeClient(answer.promise);
  await open(client);
  await fireEvent.changeText(composer(), 'First');
  await send();
  expect(composer().props.editable).toBe(true);
  await fireEvent.changeText(composer(), 'Second');
  await answer.resolve(err('timeout'));
  expect(await screen.findByText('This is taking too long. Please try again.')).toBeTruthy();
  expect(composer().props.value).toBe('Second');
});
