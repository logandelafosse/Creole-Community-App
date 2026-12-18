import { err, ok, type Client, type Result } from '@kv/kernel';
import { setUiLanguage, t } from '@kv/localization';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { NotificationToggles } from '../../native';

const PREFS = [
  { type: 'new_message', on: true },
  { type: 'reply', on: true },
  { type: 'new_follower', on: false },
  { type: 'join_request', on: true },
];

/** A client whose get_preferences and set_preference answer as given. */
function fakeClient(prefs: Result<unknown>, saved: () => Result<unknown> = () => ok(null)) {
  const rpc = jest.fn(async (name: string) =>
    name === 'get_preferences' ? prefs : name === 'set_preference' ? saved() : err('x'),
  );
  return { client: { rpc } as unknown as Client, rpc };
}

const on = (type: string) =>
  screen.getByTestId(`notification-toggle-${type}`).props.accessibilityState?.checked;
const flip = (type: string) => fireEvent.press(screen.getByTestId(`notification-toggle-${type}`));

describe('NotificationToggles', () => {
  test('shows one named switch per type with the saved choice', async () => {
    const { client } = fakeClient(ok(PREFS));
    const view = await render(<NotificationToggles client={client} />);
    await waitFor(() => expect(on('new_message')).toBe(true));
    expect(on('new_follower')).toBe(false);
    expect(screen.getByText('Notify me about')).toBeTruthy();
    expect(screen.getAllByRole('switch')).toHaveLength(4);
    for (const name of [
      'Messages',
      'Comments on my posts',
      'New followers',
      'Requests to join my groups',
    ]) {
      expect(screen.getByRole('switch', { name })).toBeTruthy();
    }
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('saves a change at once and keeps it', async () => {
    const { client, rpc } = fakeClient(ok(PREFS));
    await render(<NotificationToggles client={client} />);
    await waitFor(() => expect(on('reply')).toBe(true));
    await flip('reply');
    expect(rpc).toHaveBeenCalledWith('set_preference', { type: 'reply', on: false });
    await waitFor(() => expect(on('reply')).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('goes back to the saved choice and shows the error when saving fails', async () => {
    const { client } = fakeClient(ok(PREFS), () => err('network'));
    await render(<NotificationToggles client={client} />);
    await waitFor(() => expect(on('new_follower')).toBe(false));
    await flip('new_follower');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
    expect(on('new_follower')).toBe(false);
  });

  test('shows that it is loading while the choices are read', async () => {
    const rpc = jest.fn(() => new Promise<Result<unknown>>(() => {}));
    await render(<NotificationToggles client={{ rpc } as unknown as Client} />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
  });

  test('when the choices cannot be read it offers to try again', async () => {
    let answer: Result<unknown> = err('network');
    const rpc = jest.fn(async () => answer);
    await render(<NotificationToggles client={{ rpc } as unknown as Client} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    answer = ok(PREFS);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getAllByRole('switch')).toHaveLength(4));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a new client starts over and ignores the old read', async () => {
    let finish: (r: Result<unknown>) => void = () => {};
    const slow = { rpc: jest.fn(() => new Promise<Result<unknown>>((r) => (finish = r))) };
    const view = await render(<NotificationToggles client={slow as unknown as Client} />);
    const { client } = fakeClient(ok(PREFS.slice(0, 2)));
    await view.rerender(<NotificationToggles client={client} />);
    await waitFor(() => expect(screen.getAllByRole('switch')).toHaveLength(2));
    await act(async () => finish(ok(PREFS)));
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });

  test('in Kouri-Vini or French the labels show in English with the marker', async () => {
    setUiLanguage('lou');
    try {
      const { client } = fakeClient(ok(PREFS));
      await render(<NotificationToggles client={client} />);
      const marker = t('term.unchecked');
      expect(await screen.findByRole('switch', { name: `New followers. ${marker}` })).toBeTruthy();
      expect(screen.getByText('Notify me about', { exact: false })).toBeTruthy();
    } finally {
      await act(() => setUiLanguage('en'));
    }
  });

  test('without a client it says sign-in is not set up', async () => {
    await render(<NotificationToggles client={null} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
