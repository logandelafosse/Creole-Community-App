import { err, ok, type Client } from '@kv/kernel';
import { errorText } from '@kv/localization';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { deferred } from '../../../tools/jest/deferred';
import { watchGate } from '../../../tools/jest/watchGate';

import { MutedView } from '@/settings/MutedView';

const row = (id: string, name: string | null = `Name ${id}`) => ({
  actor_id: id,
  kind: 'member',
  name,
  avatar_media_id: null,
  muted_at: `2026-12-01T00:00:00.${id}Z`,
});
/** A full first page, so there is a next one. */
const firstPage = Array.from({ length: 30 }, (_, i) => row(String(100 + i)));

function fakeClient(rpc: (name: string, args: Record<string, unknown>) => unknown) {
  const mock = jest.fn(async (name: string, args: Record<string, unknown>) => rpc(name, args));
  return { client: { rpc: mock, view: async () => ok([]) } as unknown as Client, rpc: mock };
}

const OFFLINE = 'You seem to be offline. Check your connection and try again.';

afterEach(() => jest.restoreAllMocks());

test('a failed read says why, and Try again reads the list', async () => {
  const answers = [err('network'), ok([row('1', 'Rosa')])];
  const { client } = fakeClient(() => answers.shift());
  await render(<MutedView client={client} />);
  expect(await screen.findByText(OFFLINE)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Rosa')).toBeTruthy();
});

test('with no client it says the app cannot connect', async () => {
  await render(<MutedView client={null} />);
  expect(screen.getByText(errorText('unavailable'))).toBeTruthy();
});

test('a hidden profile keeps its row and can be unmuted', async () => {
  const { client, rpc } = fakeClient((name) => ok(name === 'my_muted' ? [row('1', null)] : null));
  await render(<MutedView client={client} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Unmute No name' }));
  expect(rpc).toHaveBeenCalledWith('unmute', { actor: '1' });
  expect(await screen.findByText("You haven't muted anyone")).toBeTruthy();
});

test('Show more asks once for the next page and adds it', async () => {
  const next = deferred<unknown>();
  const { client, rpc } = fakeClient((_, args) => (args.cursor_id ? next.promise : ok(firstPage)));
  await render(<MutedView client={client} />);
  const button = await screen.findByRole('button', { name: 'Show more' });
  await fireEvent.press(button);
  await fireEvent.press(button);
  expect(rpc.mock.calls.filter(([, args]) => args.cursor_id)).toEqual([
    ['my_muted', { page_size: 30, cursor_at: '2026-12-01T00:00:00.129Z', cursor_id: '129' }],
  ]);
  await act(() => next.resolve(ok([row('200')])));
  expect(screen.getByText('Name 200')).toBeTruthy();
  expect(screen.getByText('Name 100')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
});

test('a row unmuted while the next page loads stays off the list', async () => {
  const next = deferred<unknown>();
  const { client } = fakeClient((name, args) =>
    name === 'unmute' ? ok(null) : args.cursor_id ? next.promise : ok(firstPage),
  );
  await render(<MutedView client={client} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Show more' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Unmute Name 100' }));
  await act(() => next.resolve(ok([row('200')])));
  expect(screen.getByText('Name 200')).toBeTruthy();
  expect(screen.queryByText('Name 100')).toBeNull();
});

test('a failed Show more is explained, keeps the list and can be tried again', async () => {
  const answers = [ok(firstPage), err('network'), ok([row('200')])];
  const { client } = fakeClient(() => answers.shift());
  await render(<MutedView client={client} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Show more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE);
  expect(screen.getByText('Name 100')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Show more' }));
  expect(await screen.findByText('Name 200')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a failed Unmute says so and brings the row back', async () => {
  const { client } = fakeClient((name) =>
    name === 'unmute' ? err('network') : ok([row('1', 'Rosa')]),
  );
  await render(<MutedView client={client} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Unmute Rosa' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE);
  expect(screen.getByRole('button', { name: 'Unmute Rosa' })).toBeTruthy();
});

test('a list that arrives after Settings closed is dropped', async () => {
  const { outcomes, applied } = watchGate('list');
  const late = deferred<unknown>();
  const { client } = fakeClient(() => late.promise);
  const view = await render(<MutedView client={client} />);
  await view.unmount();
  await act(() => late.resolve(ok([row('1', 'Rosa')])));
  await expect(Promise.all(outcomes)).resolves.toEqual([false]);
  expect(applied).not.toHaveBeenCalled();
});

test("after another sign-in only the new account's list shows, whichever answers last", async () => {
  const old = deferred<unknown>();
  const first = fakeClient(() => old.promise);
  const second = fakeClient(() => ok([row('2', 'Bea')]));
  const view = await render(<MutedView client={first.client} />);
  await view.rerender(<MutedView client={second.client} />);
  expect(await screen.findByText('Bea')).toBeTruthy();
  await act(() => old.resolve(ok([row('1', 'Rosa')])));
  expect(screen.queryByText('Rosa')).toBeNull();
  expect(screen.getByText('Bea')).toBeTruthy();
});
