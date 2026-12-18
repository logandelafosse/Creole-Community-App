import { err, ok, type Client, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Share } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { EventDetail } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

// Jest's zone is America/Chicago; the event is in New York: 7 PM there, 6 PM here.
const eventRow = (over: Record<string, unknown> = {}) => ({
  event_id: 'e1',
  post_id: 'p1',
  organizer_actor_id: 'actor-1',
  organizer_kind: 'member',
  organizer_name: 'Rosa Fontenot',
  organizer_avatar_media_id: null,
  organizer_hidden: false,
  title: 'Bal de maison',
  description: 'Bring a dish.',
  starts_at: '2030-03-06T00:00:00Z',
  ends_at: '2030-03-06T02:00:00Z',
  time_zone: 'America/New_York',
  event_mode: 'in_person',
  place: 'Hall, Breaux Bridge',
  online_url: null,
  group_id: null,
  state: 'scheduled',
  going_count: 4,
  going: false,
  mine: false,
  ...over,
});

type Answer = Result<unknown> | Promise<Result<unknown>>;
type Handler = (args: Record<string, unknown>) => Answer;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const all: Record<string, Handler> = {
    get_event: () => ok([eventRow()]),
    set_going: (a) => ok(a.going ? 5 : 4),
    ...handlers,
  };
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => all[name]!(args));
  return { client: { rpc } as unknown as Client, rpc };
}

const show = (client: Client, onOpenOrganizer = jest.fn()) =>
  render(<EventDetail client={client} eventId="e1" onOpenOrganizer={onOpenOrganizer} />);

afterEach(() => {
  openLink.mockReset();
  jest.restoreAllMocks();
});

describe('EventDetail', () => {
  test("shows when in the phone's zone, the event's own zone, where, who and how many", async () => {
    const opened = jest.fn();
    const view = await show(fakeClient().client, opened);
    expect(await screen.findByText('Bal de maison')).toBeTruthy();
    expect(screen.getByText('March 5, 2030')).toBeTruthy();
    expect(screen.getByText('6:00 PM – 8:00 PM')).toBeTruthy();
    expect(screen.getByTestId('event-zone')).toHaveTextContent(
      'Where the event is: March 5, 2030 at 7:00 PM (America/New York)',
    );
    expect(screen.getByText('Hall, Breaux Bridge')).toBeTruthy();
    expect(screen.getByText('Bring a dish.')).toBeTruthy();
    expect(screen.getByText('4 going')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Organized by Rosa Fontenot'));
    expect(opened).toHaveBeenCalledWith('actor-1');
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test("no zone note when the event's zone reads the phone's clock", async () => {
    await show(
      fakeClient({ get_event: () => ok([eventRow({ time_zone: 'America/Chicago' })]) }).client,
    );
    await screen.findByText('Bal de maison');
    expect(screen.queryByTestId('event-zone')).toBeNull();
  });

  test('Going turns on at once, then keeps the count the server gives', async () => {
    let answer: (r: Result<unknown>) => void = () => undefined;
    const { client, rpc } = fakeClient({
      set_going: () => new Promise<Result<unknown>>((resolve) => (answer = resolve)),
    });
    await show(client);
    const going = await screen.findByLabelText('Going');
    expect(going.props.accessibilityState.checked).toBe(false);
    expect(screen.getByText("I'm going")).toBeTruthy();
    await fireEvent.press(going);
    expect(screen.getByLabelText('Going').props.accessibilityState.checked).toBe(true);
    expect(screen.getByText("You're going")).toBeTruthy();
    expect(screen.getByText('5 going')).toBeTruthy();
    await act(async () => answer(ok(7)));
    expect(screen.getByText('7 going')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('set_going', { event: 'e1', going: true });
  });

  test('Going goes back, with the reason, when the server refuses', async () => {
    const { client } = fakeClient({ set_going: () => err('network') });
    await show(client);
    fireEvent.press(await screen.findByLabelText('Going'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.getByLabelText('Going').props.accessibilityState.checked).toBe(false);
    expect(screen.getByText('4 going')).toBeTruthy();
  });

  test("an online event's Join online opens its link outside the app", async () => {
    openLink.mockResolvedValue(ok(undefined));
    const row = eventRow({
      event_mode: 'online',
      place: null,
      online_url: 'https://example.com/m',
    });
    await show(fakeClient({ get_event: () => ok([row]) }).client);
    fireEvent.press(await screen.findByText('Join online'));
    await waitFor(() => expect(openLink).toHaveBeenCalledWith('https://example.com/m'));
  });

  test('Add to calendar hands the event to the phone (iOS: the share sheet)', async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await show(fakeClient().client);
    fireEvent.press(await screen.findByText('Add to calendar'));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a cancelled event says so and offers neither Going nor Add to calendar', async () => {
    await show(fakeClient({ get_event: () => ok([eventRow({ state: 'cancelled' })]) }).client);
    expect(await screen.findByText('Cancelled')).toBeTruthy();
    expect(screen.queryByLabelText('Going')).toBeNull();
    expect(screen.queryByText('Add to calendar')).toBeNull();
  });

  test('a finished event says it is over', async () => {
    const past = { starts_at: '2020-03-06T00:00:00Z', ends_at: '2020-03-06T02:00:00Z' };
    await show(fakeClient({ get_event: () => ok([eventRow(past)]) }).client);
    expect(await screen.findByText('This event is over.')).toBeTruthy();
    expect(screen.queryByLabelText('Going')).toBeNull();
  });

  test("an event the caller can't see says it isn't available", async () => {
    await show(fakeClient({ get_event: () => ok([]) }).client);
    expect(await screen.findByText("This event isn't available")).toBeTruthy();
  });
});
