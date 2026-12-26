import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { NewEvent } from '@/events/NewEvent';

// Jest's zone is pinned to America/Chicago (tools/jest/setup.js).
const year = new Date().getFullYear() + 1;
const GROUPS = [
  { group_id: 'g1', name: 'Fiddle Circle', photo_media_id: null, visibility: 'public' },
  { group_id: 'g2', name: 'Porch', photo_media_id: null, visibility: 'private' },
];
const published = ok([{ event_id: 'e1', post_id: 'p1', state: 'published', reason: null }]);

type Res = Result<unknown> | Promise<Result<unknown>>;
// Each read of the groups gives the next answer; the last one repeats.
function fakeClient(created: Res = published, groups: Result<unknown>[] = [ok(GROUPS)]) {
  let reads = 0;
  const rpc = jest.fn(async (name: string) =>
    name === 'postable_groups'
      ? groups[Math.min(reads++, groups.length - 1)]
      : name === 'create_event'
        ? created
        : err('x'),
  );
  return { client: { rpc, view: jest.fn(async () => ok([])) } as unknown as Client, rpc };
}

async function show(client: Client | null) {
  const props = {
    onCreated: jest.fn(),
    onOpen: jest.fn(),
    onUnsure: jest.fn(),
    onCancel: jest.fn(),
  };
  const view = await render(<NewEvent client={client} {...props} />);
  return { view, ...props };
}

async function fill(end = '9:00 PM') {
  await fireEvent.changeText(await screen.findByLabelText('Title'), 'Bal de maison');
  await fireEvent.changeText(screen.getByLabelText('Date'), `${year}-03-06`);
  await fireEvent.changeText(screen.getByLabelText('Start time'), '18:00');
  await fireEvent.changeText(screen.getByLabelText('End time (optional)'), end);
  await fireEvent.changeText(screen.getByLabelText('Place'), 'Hall, Breaux Bridge');
}

const createCalls = (rpc: jest.Mock) => rpc.mock.calls.filter(([name]) => name === 'create_event');

describe('NewEvent', () => {
  test('creates an in-person event in a group I may post in, then opens it', async () => {
    const { client, rpc } = fakeClient();
    const { view, onCreated, onOpen } = await show(client);
    await fill();
    await fireEvent.changeText(screen.getByLabelText('Description (optional)'), 'Music.');
    await fireEvent.press(screen.getByRole('radio', { name: 'Fiddle Circle' }));
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'));
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ state: 'published' }));
    expect(createCalls(rpc)).toEqual([
      [
        'create_event',
        {
          input: {
            title: 'Bal de maison',
            description: 'Music.',
            starts_at: `${year}-03-06T18:00`,
            ends_at: `${year}-03-06T21:00`,
            time_zone: 'America/Chicago',
            mode: 'in_person',
            place: 'Hall, Breaux Bridge',
            online_url: null,
            group: 'g1',
            acting_as: null,
            content_language: 'en',
          },
        },
      ],
    ]);
  });

  test('an event can be announced in Spanish', async () => {
    const { client, rpc } = fakeClient();
    const { onOpen } = await show(client);
    await fill();
    await fireEvent.press(screen.getByRole('radio', { name: 'Spanish' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'));
    expect(createCalls(rpc)).toEqual([
      ['create_event', { input: expect.objectContaining({ content_language: 'es' }) }],
    ]);
  });

  test('the group choices are Everyone and the groups I may post in', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await screen.findByRole('radio', { name: 'Fiddle Circle' });
    expect(rpc).toHaveBeenCalledWith('postable_groups', {});
    const names = screen
      .getAllByRole('radio')
      .map((r) => r.props.accessibilityLabel as string)
      .filter((n) => ['Everyone', 'Fiddle Circle', 'Porch (private)'].includes(n));
    expect(names).toEqual(['Everyone', 'Fiddle Circle', 'Porch (private)']);
    expect(screen.getByRole('radio', { name: 'Everyone' }).props.accessibilityState.checked).toBe(
      true,
    );
  });

  test('when the groups cannot be read, only Everyone is offered', async () => {
    const { client } = fakeClient(published, [err('network')]);
    await show(client);
    expect(await screen.findByText(/only Everyone is offered/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Fiddle Circle' })).toBeNull();
  });

  test('an end time before the start is the next day, and the form names it', async () => {
    const { client, rpc } = fakeClient();
    const { onOpen } = await show(client);
    await fill('9:00 PM');
    expect(screen.queryByText(/Ends the next day/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('End time (optional)'), '1:00 AM');
    expect(screen.getByText('Ends the next day, March 7.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'));
    expect(createCalls(rpc)[0][1].input).toMatchObject({
      starts_at: `${year}-03-06T18:00`,
      ends_at: `${year}-03-07T01:00`,
    });
  });

  test('an end time at the start is refused in the form', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fill('6:00 PM');
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText('The end time must be after the start time.')).toBeTruthy();
    expect(createCalls(rpc)).toEqual([]);
  });

  test('a date too far ahead is refused in the form', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fill();
    await fireEvent.changeText(screen.getByLabelText('Date'), `${year + 2}-12-31`);
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText('An event can start up to two years from now.')).toBeTruthy();
    expect(createCalls(rpc)).toEqual([]);
  });

  test("online, with an https link, in a zone other than the phone's", async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await fill('');
    await fireEvent.press(screen.getByRole('radio', { name: 'Online' }));
    expect(screen.queryByLabelText('Place')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Link to join'), 'http://meet.example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText(/starting with https:\/\//)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Link to join'), 'https://meet.example.com');
    expect(screen.getByText('Time zone: America/Chicago')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Change time zone' }));
    await fireEvent.changeText(screen.getByLabelText('Search time zones'), 'paris');
    await fireEvent.press(screen.getByRole('radio', { name: 'Europe/Paris' }));
    expect(screen.getByText('Time zone: Europe/Paris')).toBeTruthy();
    expect(screen.queryByLabelText('Search time zones')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() => expect(createCalls(rpc)).toHaveLength(1));
    expect(createCalls(rpc)[0][1].input).toMatchObject({
      mode: 'online',
      place: null,
      online_url: 'https://meet.example.com',
      ends_at: null,
      time_zone: 'Europe/Paris',
    });
  });

  test('a held event says why in plain words before opening it', async () => {
    const held = ok([{ event_id: 'e1', post_id: 'p1', state: 'held', reason: 'held_term' }]);
    const { client } = fakeClient(held);
    const { onCreated, onOpen } = await show(client);
    await fill();
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await screen.findByRole('alert', { name: /A moderator will look at this before others/ });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ state: 'held' }));
    expect(onOpen).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Open the event' }));
    expect(onOpen).toHaveBeenCalledWith('p1');
  });

  test.each([
    ['blocked_term', /a word the community doesn't allow/],
    ['invalid', /already over can't be added/],
  ])('a refused event (%s) keeps the form and says why', async (code, words) => {
    const { client } = fakeClient(err(code));
    const { onOpen, onCreated } = await show(client);
    await fill();
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.getByLabelText('Title').props.value).toBe('Bal de maison');
    expect(onOpen).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  test.each([
    ['gone', ok([GROUPS[1]]), /That group isn't available/],
    ['unread', err('network'), /only Everyone is offered/],
  ])('a refused group read again (%s) keeps Create off', async (_, again, words) => {
    const { client, rpc } = fakeClient(err('forbidden'), [ok(GROUPS), again]);
    await show(client);
    await fill();
    await fireEvent.press(await screen.findByRole('radio', { name: 'Fiddle Circle' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText(/You can't post there right now/)).toBeTruthy();
    expect(await screen.findByText(words)).toBeTruthy();
    const create = screen.getByRole('button', { name: 'Create event' });
    expect(create.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(create);
    expect(createCalls(rpc)).toHaveLength(1);
  });

  test('a second press makes no second event; closing while creating opens nothing', async () => {
    let answer: (r: Result<unknown>) => void = () => {};
    const { client, rpc } = fakeClient(new Promise((done) => (answer = done)));
    const { view, onCreated, onOpen } = await show(client);
    await fill();
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(createCalls(rpc)).toHaveLength(1);
    await view.unmount();
    answer(published);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });
});
