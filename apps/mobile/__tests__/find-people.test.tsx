import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { hidingChanged, moment } from '@/changes';
import { FindPeople } from '@/directory/FindPeople';
import { clearMyProfile, setMyProfile } from '@/profile/store';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { watchGate } from '../../../tools/jest/watchGate';

type Args = Record<string, unknown>;

const person = (id: string, name: string, more: Args = {}) => ({
  actor_id: id,
  name,
  avatar_media_id: null,
  place: 'Lafayette',
  languages: ['lou'],
  kv_level: 'fluent',
  professions: ['plumber', 'nurse'],
  next_cursor: null,
  ...more,
});

function fakeClient(answer: (args: Args) => unknown) {
  const rpc = jest.fn(async (_name: string, args: Args) => answer(args));
  const client = { rpc, view: jest.fn(async () => ok([])) };
  return { client: client as unknown as Client, rpc };
}

const show = (client: Client | null, onOpenPerson = jest.fn()) =>
  render(
    <>
      <FindPeople client={client} onOpenPerson={onOpenPerson} />
      <PortalHost />
    </>,
  );

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

afterEach(() => act(async () => clearMyProfile()));

describe('FindPeople', () => {
  test('a row says what the person does, where, and how well they know Kouri-Vini', async () => {
    const onOpen = jest.fn();
    const { client } = fakeClient(() =>
      ok([
        person('p1', 'Rosa'),
        person('p2', 'Amos', { kv_level: null, place: null, professions: ['cook', 'wizard'] }),
        person('p3', 'Dee', {
          kv_level: null,
          languages: ['en'],
          place: null,
          professions: ['welder'],
        }),
      ]),
    );
    await show(client, onOpen);
    const row = await screen.findByLabelText('Rosa, Plumber, Nurse, Lafayette, Kouri-Vini: Fluent');
    expect(within(row).getByText('Plumber, Nurse')).toBeTruthy();
    expect(screen.getByLabelText('Amos, Cook or caterer, Kouri-Vini')).toBeTruthy();
    expect(screen.getByLabelText('Dee, Welder')).toBeTruthy();
    expect(screen.getByText(/nobody checks it/)).toBeTruthy();
    expectAccessible(screen.toJSON() as never);
    await fireEvent.press(row);
    expect(onOpen).toHaveBeenCalledWith('p1');
  });

  test('filters by profession, by Kouri-Vini, and by what is typed', async () => {
    const { client, rpc } = fakeClient((args) =>
      ok(args.profession === 'nurse' ? [person('p2', 'Cora')] : [person('p1', 'Rosa')]),
    );
    await show(client);
    expect(await screen.findByText('Rosa')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('list_people', {});

    await fireEvent.press(screen.getByTestId('people-profession'));
    await fireEvent.changeText(screen.getByTestId('profession-search'), 'NUR');
    expect(screen.queryByTestId('profession-plumber')).toBeNull();
    await fireEvent.press(screen.getByTestId('profession-nurse'));
    expect(await screen.findByText('Cora')).toBeTruthy();
    expect(screen.queryByTestId('profession-search')).toBeNull();
    expect(rpc).toHaveBeenLastCalledWith('list_people', { profession: 'nurse' });

    await fireEvent.press(screen.getByTestId('people-speaks-kv'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith('list_people', { profession: 'nurse', speaks_kv: true }),
    );
    await fireEvent.press(screen.getByTestId('people-any-profession'));
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('list_people', { speaks_kv: true }));

    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText('Search by name or place'), ' laf ');
    await act(async () => jest.advanceTimersByTime(300));
    jest.useRealTimers();
    expect(rpc).toHaveBeenLastCalledWith('list_people', { speaks_kv: true, search: 'laf' });
  });

  test('shows more after a full page, and keeps the list when that fails', async () => {
    let fail = true;
    const { client, rpc } = fakeClient((args) =>
      !args.cursor
        ? ok([person('p1', 'Rosa', { next_cursor: 'c1' })])
        : fail
          ? err('network')
          : ok([person('p2', 'Zoe')]),
    );
    await show(client);
    await fireEvent.press(await screen.findByTestId('people-more'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Rosa')).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('people-more'));
    expect(await screen.findByText('Zoe')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('list_people', { cursor: 'c1' });
    expect(screen.queryByTestId('people-more')).toBeNull();
  });

  test('says when nobody is on the list, when nobody matches, and retries', async () => {
    let fail = true;
    const { client } = fakeClient(() => (fail ? err('network') : ok([])));
    await show(client);
    const retry = await screen.findByText('Try again');
    fail = false;
    await fireEvent.press(retry);
    expect(await screen.findByText(/Nobody has added a profession yet/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('people-speaks-kv'));
    expect(await screen.findByText('Nobody matches yet.')).toBeTruthy();
  });

  test('an answer to an older filter never replaces a newer one', async () => {
    const slow = deferred<unknown>();
    const { client } = fakeClient((args) =>
      args.speaks_kv ? ok([person('p2', 'Newer')]) : slow.promise,
    );
    await show(client);
    await fireEvent.press(await screen.findByTestId('people-speaks-kv'));
    expect(await screen.findByText('Newer')).toBeTruthy();
    await act(async () => slow.resolve(ok([person('p1', 'Older')])));
    expect(screen.queryByText('Older')).toBeNull();
  });

  test('a next page that answers after the filter changed is dropped', async () => {
    const slow = deferred<unknown>();
    const { client } = fakeClient((args) =>
      args.cursor
        ? slow.promise
        : ok([person('p1', args.speaks_kv ? 'Speaker' : 'Rosa', { next_cursor: 'c1' })]),
    );
    await show(client);
    await fireEvent.press(await screen.findByTestId('people-more'));
    await fireEvent.press(screen.getByTestId('people-speaks-kv'));
    expect(await screen.findByText('Speaker')).toBeTruthy();
    await act(async () => slow.resolve(ok([person('p9', 'Late')])));
    expect(screen.queryByText('Late')).toBeNull();
    // And the button works again for the new list.
    expect(screen.getByTestId('people-more')).toBeEnabled();
  });

  test('an answer after the screen closed, or for the last account, is dropped', async () => {
    const { applied } = watchGate('list');
    const slow = deferred<unknown>();
    const first = fakeClient(() => slow.promise).client;
    const second = fakeClient(() => ok([person('p2', 'Mine')])).client;
    const view = await show(first);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    await view.rerender(<FindPeople client={second} onOpenPerson={jest.fn()} />);
    expect(await screen.findByText('Mine')).toBeTruthy();
    const before = applied.mock.calls.length;
    await view.unmount();
    await act(async () => slow.resolve(ok([person('p1', 'Theirs')])));
    expect(applied).toHaveBeenCalledTimes(before);
    jest.restoreAllMocks();
  });

  test('somebody I block leaves at once, and my own saved profile reads the list again', async () => {
    const { client, rpc } = fakeClient(() => ok([person('p1', 'Rosa'), person('p2', 'Amos')]));
    await show(client);
    expect(await screen.findByText('Rosa')).toBeTruthy();
    await act(async () => hidingChanged('p1', { blocking: true }, moment()));
    expect(screen.queryByText('Rosa')).toBeNull();
    expect(screen.getByText('Amos')).toBeTruthy();
    const calls = rpc.mock.calls.length;
    await act(async () =>
      setMyProfile({
        actorId: 'a1',
        displayName: 'Ada',
        avatarMediaId: null,
        bio: null,
        place: null,
        languages: [],
        kvLevel: null,
        professions: ['cook'],
        setupDone: true,
      }),
    );
    await waitFor(() => expect(rpc.mock.calls.length).toBe(calls + 1));
    await act(async () => hidingChanged('p1', { blocking: false }, moment()));
  });

  test('says so without a connection to the server', async () => {
    await show(null);
    expect(screen.queryByTestId('people-search')).toBeNull();
  });
});
