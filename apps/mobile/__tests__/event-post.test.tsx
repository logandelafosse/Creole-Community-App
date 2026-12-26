import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { EventPost } from '@/post/EventPost';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  shareUrl: jest.fn(),
  openExternal: jest.fn(),
}));

const nav = () => ({ onBack: jest.fn(), onOpenAuthor: jest.fn() });

function fakeClient(getEvent: () => Result<unknown>) {
  const calls: string[] = [];
  const rpc = jest.fn(async (name: string) => {
    calls.push(name);
    return name === 'get_event' ? getEvent() : err('network');
  });
  const view = jest.fn(async () => ok([]));
  return { client: { rpc, view } as unknown as Client, calls };
}

const row = {
  event_id: 'e1',
  post_id: 'p9',
  organizer_actor_id: 'a1',
  title: 'Bal de maison',
  starts_at: `${new Date().getUTCFullYear() + 1}-03-06T00:00:00Z`,
  time_zone: 'America/Chicago',
  event_mode: 'in_person',
  place: 'Hall',
  state: 'scheduled',
};

test("an event's link opens its announcing post's screen", async () => {
  const { client, calls } = fakeClient(() => ok([row]));
  const rpc = (client as unknown as { rpc: jest.Mock }).rpc;
  await render(<EventPost client={client} eventId="e1" {...nav()} />);
  await screen.findByRole('header', { name: 'Post' });
  expect(calls[0]).toBe('get_event');
  expect(rpc).toHaveBeenCalledWith('get_post', expect.objectContaining({ post: 'p9' }));
  expectAccessible(screen.toJSON() as never);
});

test("an event the caller can't see says so, with Back", async () => {
  const n = nav();
  const { client } = fakeClient(() => ok([]));
  await render(<EventPost client={client} eventId="e1" {...n} />);
  expect(await screen.findByText("This event isn't available")).toBeTruthy();
  fireEvent.press(screen.getByText('Back'));
  expect(n.onBack).toHaveBeenCalled();
});

test('while loading, and after a failed load, the screen has Back', async () => {
  const n = nav();
  const { client } = fakeClient(() => err('network'));
  await render(<EventPost client={client} eventId="e1" {...n} />);
  expect(screen.getByRole('header', { name: 'Event' })).toBeTruthy();
  fireEvent.press(screen.getByTestId('post-back'));
  expect(await screen.findByText('Try again')).toBeTruthy();
  fireEvent.press(screen.getByTestId('post-back'));
  expect(n.onBack).toHaveBeenCalledTimes(2);
});

test('a failed load offers Try again', async () => {
  let fail = true;
  const { client, calls } = fakeClient(() => (fail ? err('network') : ok([])));
  await render(<EventPost client={client} eventId="e1" {...nav()} />);
  fail = false;
  fireEvent.press(await screen.findByText('Try again'));
  expect(await screen.findByText("This event isn't available")).toBeTruthy();
  expect(calls.filter((c) => c === 'get_event')).toHaveLength(2);
});
