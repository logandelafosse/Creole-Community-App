import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { DeleteAccount } from '../../native';

const calls: string[] = [];

async function setup({
  request = ok('2027-01-01T12:00:00+00:00'),
  signOut = ok(null),
}: { request?: Result<unknown>; signOut?: Result<null> } = {}) {
  calls.length = 0;
  const rpc = jest.fn(async (name: string) => {
    calls.push(name);
    return request;
  });
  const client = { rpc } as unknown as Client;
  const onSignOut = jest.fn(async () => {
    calls.push('signOut');
    return signOut;
  });
  const onPending = jest.fn();
  const onKeep = jest.fn();
  await render(
    <DeleteAccount client={client} onSignOut={onSignOut} onPending={onPending} onKeep={onKeep} />,
  );
  return { rpc, onSignOut, onPending, onKeep };
}

const DELETE = { name: 'Delete my account' };

test('says what happens, and when, before anything is deleted', async () => {
  const { rpc } = await setup();
  for (const text of [
    'Your profile, posts, comments and messages are hidden from everyone straight away.',
    'After 14 days, they are erased for good.',
    'Until then, you can sign in again and cancel the deletion.',
    "You'll be signed out on every phone.",
  ]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(rpc).not.toHaveBeenCalled();
});

test('the delete button is destructive; it requests the deletion, then signs out everywhere', async () => {
  const { onPending } = await setup();
  const button = screen.getByRole('button', DELETE);
  expect(button.props.className).toContain('bg-destructive-soft');
  await fireEvent.press(button);
  await waitFor(() => expect(calls).toEqual(['request_deletion', 'signOut']));
  expect(onPending).not.toHaveBeenCalled();
});

test('a second tap while the request runs does not ask twice', async () => {
  const { rpc } = await setup();
  const button = screen.getByRole('button', DELETE);
  await fireEvent.press(button);
  await fireEvent.press(button);
  await waitFor(() => expect(calls).toContain('signOut'));
  expect(rpc).toHaveBeenCalledTimes(1);
});

test('a refused request says why, signs nobody out, and can be tried again', async () => {
  const { onSignOut, rpc } = await setup({ request: err('network') });
  await fireEvent.press(screen.getByRole('button', DELETE));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.getByRole('button', DELETE)).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', DELETE));
  expect(rpc).toHaveBeenCalledTimes(2);
});

test('if signing out fails after the request, the gate takes over', async () => {
  const { onPending } = await setup({ signOut: err('network') });
  await fireEvent.press(screen.getByRole('button', DELETE));
  await waitFor(() => expect(onPending).toHaveBeenCalledTimes(1));
});

test('Keep my account goes back without deleting', async () => {
  const { rpc, onKeep } = await setup();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep my account' }));
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalled();
});

test('every control is labelled and large enough', async () => {
  await setup();
  expect(unlabeledControls(screen.toJSON())).toEqual([]);
  expect(smallTouchTargets(screen.toJSON())).toEqual([]);
});
