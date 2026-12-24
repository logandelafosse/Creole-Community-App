import { err, ok, type Client, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Calendar from 'expo-calendar/legacy';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { EventDetail } from '../../native';

jest.mock('@kv/kernel/native', () => ({
  inExpoGo: () => false,
  hasNativeModule: () => true,
  openExternal: jest.fn(),
}));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;
jest.mock('expo-calendar/legacy', () => ({
  createEventInCalendarAsync: jest.fn(),
  getCalendarPermissionsAsync: jest.fn(),
  requestCalendarPermissionsAsync: jest.fn(),
}));
const addEvent = jest.mocked(Calendar.createEventInCalendarAsync);

// Jest's zone is America/Chicago; the event is in New York: 7 PM there, 6 PM here.
// Next year's March 6 at 00:00 UTC: always ahead, and always in standard time.
const YEAR = new Date().getUTCFullYear() + 1;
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
  starts_at: `${YEAR}-03-06T00:00:00Z`,
  ends_at: `${YEAR}-03-06T02:00:00Z`,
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

const show = (client: Client, onOpenOrganizer = jest.fn(), onEdit?: (id: string) => void) =>
  render(
    <EventDetail client={client} eventId="e1" onOpenOrganizer={onOpenOrganizer} onEdit={onEdit} />,
  );

afterEach(() => {
  openLink.mockReset();
  addEvent.mockReset();
  jest.restoreAllMocks();
});

describe('EventDetail', () => {
  test("shows when in the phone's zone, the event's own zone, where, who and how many", async () => {
    const opened = jest.fn();
    const view = await show(fakeClient().client, opened);
    expect(await screen.findByText('Bal de maison')).toBeTruthy();
    expect(screen.getByText(`March 5, ${YEAR}`)).toBeTruthy();
    expect(screen.getByText('6:00 PM – 8:00 PM')).toBeTruthy();
    expect(screen.getByTestId('event-zone')).toHaveTextContent(
      `Where the event is: March 5, ${YEAR} at 7:00 PM (America/New York)`,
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
    // Its spoken name is the text it shows (WCAG 2.5.3); the switch state says on or off.
    const going = await screen.findByRole('switch', { name: "I'm going" });
    expect(going.props.accessibilityState.checked).toBe(false);
    await fireEvent.press(going);
    const on = screen.getByRole('switch', { name: "You're going" });
    expect(on.props.accessibilityState.checked).toBe(true);
    expect(screen.getByText('5 going')).toBeTruthy();
    await act(async () => answer(ok(7)));
    expect(screen.getByText('7 going')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('set_going', { event: 'e1', going: true });
  });

  test('turning Going off takes one from the count at once', async () => {
    let answer: (r: Result<unknown>) => void = () => undefined;
    const { client, rpc } = fakeClient({
      get_event: () => ok([eventRow({ going: true })]),
      set_going: () => new Promise<Result<unknown>>((resolve) => (answer = resolve)),
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('switch', { name: "You're going" }));
    expect(screen.getByRole('switch', { name: "I'm going" }).props.accessibilityState.checked).toBe(
      false,
    );
    expect(screen.getByText('3 going')).toBeTruthy();
    await act(async () => answer(ok(3)));
    expect(rpc).toHaveBeenCalledWith('set_going', { event: 'e1', going: false });
  });

  test('Going goes back, with the reason, when the server refuses', async () => {
    const { client } = fakeClient({ set_going: () => err('network') });
    await show(client);
    fireEvent.press(await screen.findByRole('switch', { name: "I'm going" }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.getByRole('switch', { name: "I'm going" }).props.accessibilityState.checked).toBe(
      false,
    );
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

  test("Add to calendar opens the phone's own calendar with this one event", async () => {
    addEvent.mockResolvedValue({ action: 'saved', id: 'x' } as never);
    await show(fakeClient().client);
    fireEvent.press(await screen.findByText('Add to calendar'));
    await waitFor(() => expect(addEvent).toHaveBeenCalledTimes(1));
    expect(addEvent.mock.calls[0]?.[0]).toMatchObject({
      title: 'Bal de maison',
      startDate: new Date(`${YEAR}-03-06T00:00:00Z`),
      endDate: new Date(`${YEAR}-03-06T02:00:00Z`),
      location: 'Hall, Breaux Bridge',
      notes: 'Bring a dish.',
      timeZone: 'America/New_York',
    });
    expect(openLink).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('Add to calendar says why, when the calendar would not open', async () => {
    addEvent.mockRejectedValue(new Error('No activity found'));
    await show(fakeClient().client);
    fireEvent.press(await screen.findByText('Add to calendar'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText("Your calendar didn't open. Try again.")).toBeTruthy();
  });

  test('a cancelled event says so and offers neither Going nor Add to calendar', async () => {
    await show(fakeClient({ get_event: () => ok([eventRow({ state: 'cancelled' })]) }).client);
    expect(await screen.findByText('Cancelled')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('Add to calendar')).toBeNull();
  });

  test('a finished event says it is over', async () => {
    const past = { starts_at: '2020-03-06T00:00:00Z', ends_at: '2020-03-06T02:00:00Z' };
    await show(fakeClient({ get_event: () => ok([eventRow(past)]) }).client);
    expect(await screen.findByText('This event is over.')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  test("an event the caller can't see says it isn't available", async () => {
    await show(fakeClient({ get_event: () => ok([]) }).client);
    expect(await screen.findByText("This event isn't available")).toBeTruthy();
  });

  describe('change and cancel (K85)', () => {
    test('only the organizer of an event still to come gets Edit and Cancel', async () => {
      const onEdit = jest.fn();
      const mine = fakeClient({ get_event: () => ok([eventRow({ mine: true })]) });
      const view = await show(mine.client, jest.fn(), onEdit);
      await fireEvent.press(await screen.findByText('Edit event'));
      expect(onEdit).toHaveBeenCalledWith('e1');
      expect(screen.getByText('Cancel event')).toBeTruthy();
      expect(unlabeledControls(view.toJSON())).toEqual([]);
      expect(smallTouchTargets(view.toJSON())).toEqual([]);
    });

    test.each([
      ['someone else', { mine: false }],
      ['cancelled', { mine: true, state: 'cancelled' }],
      ['over', { mine: true, starts_at: '2020-03-06T00:00:00Z', ends_at: '2020-03-06T02:00:00Z' }],
    ])('no Edit or Cancel when the event is %s', async (_name, over) => {
      await show(
        fakeClient({ get_event: () => ok([eventRow(over)]) }).client,
        jest.fn(),
        jest.fn(),
      );
      await screen.findByText('Bal de maison');
      expect(screen.queryByText('Edit event')).toBeNull();
      expect(screen.queryByText('Cancel event')).toBeNull();
    });

    test('Cancel asks first, announced; keeping sends nothing; a refusal says why', async () => {
      const { client, rpc } = fakeClient({
        get_event: () => ok([eventRow({ mine: true })]),
        cancel_event: () => err('network'),
      });
      await show(client);
      // With no edit screen given, Cancel stands alone.
      expect(await screen.findByText('Cancel event')).toBeTruthy();
      expect(screen.queryByText('Edit event')).toBeNull();
      await fireEvent.press(await screen.findByText('Cancel event'));
      expect(screen.getByRole('alert')).toHaveTextContent(/Everyone going gets a notification/);
      await fireEvent.press(screen.getByText('Keep the event'));
      expect(screen.queryByTestId('event-cancel-confirm')).toBeNull();
      expect(rpc).not.toHaveBeenCalledWith('cancel_event', expect.anything());
      await fireEvent.press(screen.getByText('Cancel event'));
      await fireEvent.press(screen.getByText('Yes, cancel it'));
      expect(await screen.findByText(/offline/)).toBeTruthy();
      expect(screen.getByTestId('event-cancel-confirm')).toBeTruthy();
    });

    test('a confirmed cancel is busy while saving, then shows the event cancelled', async () => {
      let state = 'scheduled';
      let answer: (r: Result<unknown>) => void = () => {};
      const { client, rpc } = fakeClient({
        get_event: () => ok([eventRow({ mine: true, state })]),
        cancel_event: () => new Promise((done) => (answer = done)),
      });
      await show(client);
      await fireEvent.press(await screen.findByText('Cancel event'));
      await fireEvent.press(screen.getByText('Yes, cancel it'));
      expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
      state = 'cancelled';
      await act(async () => answer(ok(undefined)));
      expect(await screen.findByText('Cancelled')).toBeTruthy();
      expect(rpc).toHaveBeenCalledWith('cancel_event', { event: 'e1' });
      expect(screen.queryByTestId('event-cancel-confirm')).toBeNull();
      expect(screen.queryByText('Cancel event')).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
    });
  });
});
