import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { eventsChanged } from '../../index';
import { EventList } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));

// Jest's zone is America/Chicago: 00:00Z on March 6 is 6 PM on March 5.
const row = (id: string, mode: 'online' | 'in_person', over: Record<string, unknown> = {}) => ({
  event_id: id,
  post_id: `post-${id}`,
  organizer_actor_id: 'actor-1',
  organizer_kind: 'member',
  organizer_name: 'Rosa Fontenot',
  organizer_avatar_media_id: null,
  organizer_hidden: false,
  title: `Event ${id}`,
  description: null,
  starts_at: '2027-03-06T00:00:00Z',
  ends_at: '2027-03-06T02:00:00Z',
  time_zone: 'America/Chicago',
  event_mode: mode,
  place: mode === 'in_person' ? `Hall ${id}` : null,
  online_url: mode === 'online' ? `https://example.com/${id}` : null,
  group_id: null,
  state: 'scheduled',
  going_count: 3,
  going: false,
  mine: false,
  next_cursor: null,
  ...over,
});

const ALL = [row('e1', 'in_person'), row('e2', 'online', { state: 'cancelled' })];

type Handler = (args: Record<string, unknown>) => Result<unknown>;

function fakeClient(
  list: Handler = (a) => ok(ALL.filter((r) => !a.mode || r.event_mode === a.mode)),
) {
  const calls: Record<string, unknown>[] = [];
  const rpc = jest.fn(async (_name: string, args: Record<string, unknown>) => {
    calls.push(args);
    return list(args);
  });
  return { client: { rpc } as unknown as Client, calls };
}

describe('EventList', () => {
  test('lists events with their hours, place or Online, and going count, in one label', async () => {
    const { client } = fakeClient();
    const view = await render(<EventList client={client} onOpenEvent={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(2));
    expect(screen.getByText('Hall e1')).toBeTruthy();
    expect(screen.getAllByText('6:00 PM – 8:00 PM')).toHaveLength(2);
    // The date pill is drawn for sight; the row's label says the date.
    expect(screen.getAllByText('March 5', { includeHiddenElements: true })).toHaveLength(2);
    expect(
      screen.getByLabelText('Event e1. March 5, 2027. 6:00 PM – 8:00 PM. Hall e1. 3 going'),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(
        'Event e2. Cancelled. March 5, 2027. 6:00 PM – 8:00 PM. Online. 3 going',
      ),
    ).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    // No form to open: no Create button.
    expect(screen.queryByRole('button', { name: 'Create an event' })).toBeNull();
  });

  test('Online and In person ask for that mode only; All asks for every event', async () => {
    const { client, calls } = fakeClient();
    await render(<EventList client={client} onOpenEvent={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(2));
    expect(screen.getByLabelText('All').props.accessibilityState.checked).toBe(true);
    fireEvent.press(screen.getByLabelText('Online'));
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(1));
    expect(screen.getByText('Event e2')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('In person'));
    await waitFor(() => expect(screen.getByText('Event e1')).toBeTruthy());
    expect(calls).toEqual([{}, { mode: 'online' }, { mode: 'in_person' }]);
  });

  test('an event opens with its post', async () => {
    const onOpen = jest.fn();
    const { client } = fakeClient();
    await render(<EventList client={client} onOpenEvent={onOpen} />);
    fireEvent.press((await screen.findAllByTestId('event-row'))[0]!);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1', postId: 'post-e1' }));
  });

  test('loads the next page at the end, with the cursor', async () => {
    const pages: Record<string, unknown[]> = {
      first: [row('e1', 'online', { next_cursor: 'c1' })],
      c1: [row('e2', 'online')],
    };
    const { client, calls } = fakeClient((a) => ok(pages[(a.cursor as string) ?? 'first']));
    await render(<EventList client={client} onOpenEvent={jest.fn()} />);
    await screen.findByText('Event e1');
    fireEvent(screen.getByTestId('events-list'), 'onEndReached');
    await screen.findByText('Event e2');
    expect(calls).toEqual([{}, { cursor: 'c1' }]);
  });

  test('says when there are none, of a kind or at all, and offers Retry after a failure', async () => {
    let fail = true;
    const { client } = fakeClient(() => (fail ? err('network') : ok([])));
    await render(<EventList client={client} onOpenEvent={jest.fn()} />);
    fail = false;
    fireEvent.press(await screen.findByText('Try again'));
    expect(await screen.findByText('No upcoming events')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Online'));
    expect(await screen.findByText('No upcoming events of this kind')).toBeTruthy();
  });

  test('with no connection to the server, says it is unavailable', async () => {
    await render(<EventList client={null} onOpenEvent={jest.fn()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });

  test('Create an event opens the form; a new version reads the list again', async () => {
    const { client, calls } = fakeClient();
    const onCreate = jest.fn();
    const view = await render(
      <EventList client={client} onOpenEvent={jest.fn()} onCreate={onCreate} version={0} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(2));
    await fireEvent.press(screen.getByRole('button', { name: 'Create an event' }));
    expect(onCreate).toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    await view.rerender(
      <EventList client={client} onOpenEvent={jest.fn()} onCreate={onCreate} version={1} />,
    );
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('events-list').props.refreshing).toBe(false));
    // A notice cleared (no version) reads nothing again.
    await view.rerender(<EventList client={client} onOpenEvent={jest.fn()} onCreate={onCreate} />);
    expect(calls).toHaveLength(2);
  });

  test('a change elsewhere reads page one again: a cancelled event leaves', async () => {
    let rows = [row('e1', 'in_person'), row('e3', 'online')];
    const { client, calls } = fakeClient(() => ok(rows));
    await render(<EventList client={client} onOpenEvent={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(2));
    rows = [rows[0]!];
    await act(async () => eventsChanged());
    await waitFor(() => expect(screen.queryByText('Event e3')).toBeNull());
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
  });
});
