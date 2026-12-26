import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { EventEdit } from '../../native';

// 7 PM to 9 PM in New York; the form shows the event's clock, not the phone's.
const eventRow = (over: Record<string, unknown> = {}) => ({
  event_id: 'e1',
  post_id: 'p1',
  organizer_actor_id: 'actor-1',
  title: 'Bal de maison',
  description: 'Bring a dish.',
  starts_at: '2030-03-06T00:00:00Z',
  ends_at: '2030-03-06T02:00:00Z',
  time_zone: 'America/New_York',
  event_mode: 'in_person',
  place: 'Hall, Breaux Bridge',
  state: 'scheduled',
  mine: true,
  ...over,
});

type Handler = (args: Record<string, unknown>) => Result<unknown>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const all: Record<string, Handler> = {
    get_event: () => ok([eventRow()]),
    update_event: () => ok([{ event_id: 'e1', post_id: 'p1', state: 'published', reason: null }]),
    ...handlers,
  };
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => all[name]!(args));
  return { client: { rpc } as unknown as Client, rpc };
}

const show = (client: Client, onSaved = jest.fn()) =>
  render(<EventEdit client={client} eventId="e1" onSaved={onSaved} />);
const field = (id: string) => screen.getByTestId(`event-edit-${id}`);
const updates = (rpc: jest.Mock) => rpc.mock.calls.filter(([name]) => name === 'update_event');

// The event is a few months away: how far ahead one may start is counted from now.
beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-01-01T12:00:00Z')));
afterEach(() => jest.restoreAllMocks());

describe('EventEdit (K85)', () => {
  test("starts from the event as it is, its times on the event's own clock", async () => {
    const view = await show(fakeClient().client);
    expect(await screen.findByDisplayValue('Bal de maison')).toBeTruthy();
    expect(field('description').props.value).toBe('Bring a dish.');
    expect(field('starts').props.value).toBe('2030-03-05 19:00');
    expect(field('ends').props.value).toBe('2030-03-05 21:00');
    expect(field('where').props.value).toBe('Hall, Breaux Bridge');
    expect(screen.getByText(/on the event's clock \(America\/New York\)/)).toBeTruthy();
    expect(screen.getByLabelText('Place')).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('Save sends only what changed (nothing when nothing did), then goes back', async () => {
    const { client, rpc } = fakeClient();
    const onSaved = jest.fn();
    await show(client, onSaved);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(updates(rpc)).toEqual([]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(field('starts'), '2030-03-05 20:00');
    await fireEvent.changeText(field('ends'), '');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(updates(rpc)).toEqual([
      ['update_event', { event: 'e1', patch: { starts_at: '2030-03-05 20:00', ends_at: null } }],
    ]);
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  test('two quick taps on Save send one request, and a save that failed can be tried again', async () => {
    const saved = { event_id: 'e1', post_id: 'p1', state: 'published', reason: null };
    const answers = [err('network'), ok([saved])];
    const { client, rpc } = fakeClient({ update_event: () => answers.shift()! });
    const onSaved = jest.fn();
    await show(client, onSaved);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.changeText(field('title'), 'Bal de maison, encore');
    const press = field('save').props.onClick as (event: unknown) => void;
    await act(async () => {
      press({ nativeEvent: {} });
      press({ nativeEvent: {} });
    });
    expect(updates(rpc)).toHaveLength(1);
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    await fireEvent.press(field('save'));
    expect(updates(rpc)).toHaveLength(2);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test('says what to fix, by field, and sends nothing', async () => {
    const { client, rpc } = fakeClient();
    const onSaved = jest.fn();
    await show(client, onSaved);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.changeText(field('title'), ' ');
    await fireEvent.changeText(field('starts'), 'Friday at 7');
    await fireEvent.changeText(field('ends'), '2030-03-04 21:00');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('Fill this in.')).toBeTruthy();
    expect(screen.getByText('Write the time like 2027-03-14 18:30.')).toBeTruthy();
    expect(field('title').props['aria-invalid']).toBe(true);
    await fireEvent.changeText(field('title'), 'Bal');
    await fireEvent.changeText(field('starts'), '2030-03-05 19:00');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('The end must be after the start.')).toBeTruthy();
    expect(updates(rpc)).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  test('an end earlier in the day is the next day, and the form names it', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await screen.findByDisplayValue('Bal de maison');
    expect(screen.queryByText(/Ends the next day/)).toBeNull();
    await fireEvent.changeText(field('ends'), '2030-03-05 01:00');
    expect(screen.getByText('Ends the next day, March 6.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Save changes'));
    expect(updates(rpc)).toEqual([
      ['update_event', { event: 'e1', patch: { ends_at: '2030-03-06 01:00' } }],
    ]);
  });

  test('names a start too far ahead and an event too long', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.changeText(field('ends'), '2030-05-05 21:00');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('An event can last up to 31 days.')).toBeTruthy();
    await fireEvent.changeText(field('starts'), '2032-03-05 19:00');
    await fireEvent.changeText(field('ends'), '');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('An event can start up to two years from now.')).toBeTruthy();
    expect(updates(rpc)).toEqual([]);
  });

  test('an online event edits its link, which must be https', async () => {
    const online = eventRow({
      event_mode: 'online',
      place: null,
      online_url: 'https://example.com/m',
    });
    const { client, rpc } = fakeClient({ get_event: () => ok([online]) });
    await show(client);
    await screen.findByDisplayValue('https://example.com/m');
    expect(screen.getByLabelText('Online link')).toBeTruthy();
    await fireEvent.changeText(field('where'), 'example.com/n');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('Use a link that starts with https://')).toBeTruthy();
    await fireEvent.changeText(field('where'), 'https://example.com/n');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(updates(rpc)).toEqual([
      ['update_event', { event: 'e1', patch: { online_url: 'https://example.com/n' } }],
    ]);
  });

  test('a refused save says why and stays on the form', async () => {
    const onSaved = jest.fn();
    await show(fakeClient({ update_event: () => err('network') }).client, onSaved);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.changeText(field('title'), 'Bal de maison, encore');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(onSaved).not.toHaveBeenCalled();
  });

  test('a change that waits for review says so before going back', async () => {
    const onSaved = jest.fn();
    const reason = 'held_for_review';
    const update_event = () => ok([{ event_id: 'e1', post_id: 'p1', state: 'held', reason }]);
    const view = await show(fakeClient({ update_event }).client, onSaved);
    await screen.findByDisplayValue('Bal de maison');
    await fireEvent.changeText(field('title'), 'Bal de maison, encore');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^Thanks\. This will be checked before others see it\. Only you can see this for now\./,
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByText('Open the event'));
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['not theirs', { mine: false }],
    ['cancelled', { state: 'cancelled' }],
    ['over', { starts_at: '2020-03-06T00:00:00Z', ends_at: '2020-03-06T02:00:00Z' }],
  ])('an event that is %s has no form', async (_name, over) => {
    await show(fakeClient({ get_event: () => ok([eventRow(over)]) }).client);
    expect(await screen.findByText("You can't edit this event")).toBeTruthy();
    expect(screen.queryByText('Save changes')).toBeNull();
  });
});
