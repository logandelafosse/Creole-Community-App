import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { MessageButton } from '../../native';

function fakeClient(can: Result<unknown>, opened: Result<unknown> = ok('c9')) {
  const rpc = jest.fn(async (name: string) =>
    name === 'can_message' ? can : name === 'open_direct' ? opened : err('x'),
  );
  return { client: { rpc } as unknown as Client, rpc };
}

const disabled = () => screen.getByTestId('profile-message').props.accessibilityState?.disabled;

describe('MessageButton', () => {
  test('opens or starts the conversation with this member', async () => {
    const onOpen = jest.fn();
    const { client, rpc } = fakeClient(ok(true));
    const view = await render(<MessageButton client={client} actorId="b1" onOpen={onOpen} />);
    expect(rpc).toHaveBeenCalledWith('can_message', { actor: 'b1' });
    await waitFor(() => expect(disabled()).toBe(false));
    expect(rpc).not.toHaveBeenCalledWith('open_direct', expect.anything());
    await fireEvent.press(screen.getByRole('button', { name: 'Message' }));
    expect(rpc).toHaveBeenCalledWith('open_direct', { actor: 'b1' });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('c9'));
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('is disabled, with the reason, when I may not message them', async () => {
    const { client, rpc } = fakeClient(ok(false));
    await render(<MessageButton client={client} actorId="b1" onOpen={jest.fn()} />);
    expect(await screen.findByText("You can't message this member right now.")).toBeTruthy();
    expect(disabled()).toBe(true);
    await fireEvent.press(screen.getByTestId('profile-message'));
    expect(rpc).not.toHaveBeenCalledWith('open_direct', expect.anything());
  });

  test('a refused open shows the reason and disables the button', async () => {
    const onOpen = jest.fn();
    const { client } = fakeClient(ok(true), err('not_accepting_messages'));
    await render(<MessageButton client={client} actorId="b1" onOpen={onOpen} />);
    await waitFor(() => expect(disabled()).toBe(false));
    await fireEvent.press(screen.getByTestId('profile-message'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This member isn't taking messages from you.",
    );
    expect(disabled()).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test('a double tap opens the conversation once', async () => {
    const onOpen = jest.fn();
    const { client, rpc } = fakeClient(ok(true));
    await render(<MessageButton client={client} actorId="b1" onOpen={onOpen} />);
    await waitFor(() => expect(disabled()).toBe(false));
    // Both taps land before React re-renders with the button disabled.
    const { onClick } = screen.getByTestId('profile-message').props;
    await act(async () => {
      onClick({ nativeEvent: {} });
      onClick({ nativeEvent: {} });
    });
    expect(rpc.mock.calls.filter((c) => c[0] === 'open_direct')).toHaveLength(1);
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  });
});
