import { err, ok, type Result } from '@kv/kernel';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { SignOutButton } from '../../native';

async function setup(result: Result<null> = ok(null)) {
  const onSignOut = jest.fn(async () => result);
  await render(<SignOutButton onSignOut={onSignOut} />);
  return onSignOut;
}

test('asks once before signing out, and signs out on yes', async () => {
  const onSignOut = await setup();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.getByText('Sign out on this phone?')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

test('Cancel goes back without signing out', async () => {
  const onSignOut = await setup();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.queryByText('Sign out on this phone?')).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
});

test('a failed sign-out says so and can be tried again', async () => {
  const onSignOut = await setup(err('network'));
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Yes, sign out' })).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, sign out' }));
  expect(onSignOut).toHaveBeenCalledTimes(2);
});

test('every control is labelled and large enough', async () => {
  await setup();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  expect(unlabeledControls(screen.toJSON())).toEqual([]);
  expect(smallTouchTargets(screen.toJSON())).toEqual([]);
});
