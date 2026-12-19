import { err, ok, type Client, type Result } from '@kv/kernel';
import { formatDate } from '@kv/localization';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { DeletionPending } from '../../native';

const PURGE = '2027-01-01T12:00:00+00:00';
const pendingGate = (purgeAt: string | null = PURGE) =>
  ok([
    { state: 'deletion_pending', rules_version_due: null, ui_language: 'en', purge_at: purgeAt },
  ]);

async function setup({
  gate = pendingGate(),
  cancel = ok('active'),
}: { gate?: Result<unknown>; cancel?: Result<unknown> } = {}) {
  const rpc = jest.fn(async (name: string) => (name === 'get_gate' ? gate : cancel));
  const client = { rpc } as unknown as Client;
  const onCancelled = jest.fn();
  const onSignOut = jest.fn(async () => ok(null));
  await render(<DeletionPending client={client} onCancelled={onCancelled} onSignOut={onSignOut} />);
  return { rpc, onCancelled, onSignOut };
}

const CANCEL = { name: 'Cancel the deletion' };

test('shows when the account will be erased, read from the server', async () => {
  await setup();
  const date = formatDate(new Date(PURGE));
  expect(await screen.findByText(`They will be erased for good on ${date}.`)).toBeTruthy();
  expect(
    screen.getByText('Your profile, posts, comments and messages are hidden from everyone.'),
  ).toBeTruthy();
});

test('without a date, it still explains and offers both actions', async () => {
  await setup({ gate: err('network') });
  expect(
    await screen.findByText('They will be erased for good when the waiting time ends.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', CANCEL)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
});

test('Cancel the deletion is the main action, and brings the account back', async () => {
  const { rpc, onCancelled } = await setup();
  const button = screen.getByRole('button', CANCEL);
  expect(button.props.className).toContain('bg-primary');
  await fireEvent.press(button);
  expect(rpc).toHaveBeenCalledWith('cancel_deletion', {});
  await waitFor(() => expect(onCancelled).toHaveBeenCalledWith('active'));
});

test('a failed cancel says why and can be tried again', async () => {
  const { rpc, onCancelled } = await setup({ cancel: err('network') });
  await fireEvent.press(screen.getByRole('button', CANCEL));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onCancelled).not.toHaveBeenCalled();
  expect(screen.getByRole('button', CANCEL)).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', CANCEL));
  expect(rpc.mock.calls.filter(([name]) => name === 'cancel_deletion')).toHaveLength(2);
});

test('Sign out is off while a cancel is on its way', async () => {
  let answer: (r: Result<unknown>) => void = () => {};
  const rpc = jest.fn((name: string) =>
    name === 'get_gate'
      ? Promise.resolve(pendingGate())
      : new Promise<Result<unknown>>((resolve) => {
          answer = resolve;
        }),
  );
  const client = { rpc } as unknown as Client;
  const onSignOut = jest.fn(async () => ok(null));
  await render(<DeletionPending client={client} onCancelled={jest.fn()} onSignOut={onSignOut} />);
  await screen.findByText(/erased for good on/);
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  await fireEvent.press(screen.getByRole('button', CANCEL));
  expect(screen.getByRole('button', { name: 'Yes, sign out' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(onSignOut).not.toHaveBeenCalled();
  answer(err('network'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Yes, sign out' })).toBeEnabled();
});

test('Sign out asks once, then signs out', async () => {
  const { onSignOut, rpc } = await setup();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(onSignOut).toHaveBeenCalledTimes(1);
  expect(rpc.mock.calls.some(([name]) => name === 'cancel_deletion')).toBe(false);
});

test('every control is labelled and large enough', async () => {
  await setup();
  await screen.findByText(/erased for good on/);
  expect(unlabeledControls(screen.toJSON())).toEqual([]);
  expect(smallTouchTargets(screen.toJSON())).toEqual([]);
});
