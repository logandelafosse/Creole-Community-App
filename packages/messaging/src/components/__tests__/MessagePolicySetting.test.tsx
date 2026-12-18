import { err, ok, type Client } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { MessagePolicySetting } from '../../native';

/** A client whose get_message_policy and set_message_policy answer as given. */
function fakeClient(policy: unknown, saved: unknown = ok(null)) {
  const rpc = jest.fn(async (name: string) =>
    name === 'get_message_policy' ? policy : name === 'set_message_policy' ? saved : err('x'),
  );
  return { client: { rpc } as unknown as Client, rpc };
}

const checked = (id: string) =>
  screen.getByTestId(`message-policy-${id}`).props.accessibilityState?.checked;

describe('MessagePolicySetting', () => {
  test('shows the current policy as one checked radio, every control named', async () => {
    const { client } = fakeClient(ok('following'));
    const view = await render(<MessagePolicySetting client={client} />);
    await waitFor(() => expect(checked('following')).toBe(true));
    expect(checked('everyone')).toBe(false);
    expect(checked('nobody')).toBe(false);
    expect(screen.getByText('Who can message you')).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'People I follow' })).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('saves a change and keeps it checked', async () => {
    const { client, rpc } = fakeClient(ok('everyone'));
    await render(<MessagePolicySetting client={client} />);
    await waitFor(() => expect(checked('everyone')).toBe(true));
    await fireEvent.press(screen.getByTestId('message-policy-nobody'));
    expect(rpc).toHaveBeenCalledWith('set_message_policy', { policy: 'nobody' });
    await waitFor(() => expect(checked('nobody')).toBe(true));
    expect(checked('everyone')).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('shows the error text and goes back to the saved policy when saving fails', async () => {
    const { client } = fakeClient(ok('everyone'), err('rate_limited'));
    await render(<MessagePolicySetting client={client} />);
    await waitFor(() => expect(checked('everyone')).toBe(true));
    await fireEvent.press(screen.getByTestId('message-policy-following'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByText(
        "You've done that too many times for now. Please wait a while and try again.",
      ),
    ).toBeTruthy();
    expect(checked('everyone')).toBe(true);
    expect(checked('following')).toBe(false);
  });

  test('shows the error text when the policy cannot be read', async () => {
    const { client } = fakeClient(err('network'));
    await render(<MessagePolicySetting client={client} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
  });

  test('without a client the choices show but cannot be pressed', async () => {
    await render(<MessagePolicySetting client={null} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
    expect(screen.getByTestId('message-policy-everyone').props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });
});
