import { fireEvent, render, screen } from '@testing-library/react-native';
import type { JsonElement } from 'test-renderer';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { FeedbackSettingsRows } from '../../native';
import { exposedIcons } from './icons';

function show(waiting: number, off = false) {
  const props = { onSend: jest.fn(), onHistory: jest.fn() };
  const view = render(<FeedbackSettingsRows waiting={waiting} off={off} {...props} />);
  return { view, ...props };
}

test('two rows: Send feedback with its line, and Your feedback; each opens its screen', async () => {
  const { view, onSend, onHistory } = show(0);
  const json = (await view).toJSON() as JsonElement;
  expectAccessible(json as never);
  expect(exposedIcons(json)).toBe(0);
  // Nothing waits: no count line and no badge.
  expect(screen.queryByText(/waiting to send/)).toBeNull();
  expect(screen.queryByText('0')).toBeNull();

  await fireEvent.press(
    screen.getByRole('button', { name: "Send feedback, Something isn't working, or an idea" }),
  );
  expect(onSend).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Your feedback' }));
  expect(onHistory).toHaveBeenCalledTimes(1);
});

test('items waiting on this phone show as a line and a count badge on Your feedback', async () => {
  const { view, onHistory } = show(2);
  expectAccessible((await view).toJSON() as never);
  expect(screen.getByText('2 waiting to send')).toBeTruthy();
  expect(screen.getByText('2')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Your feedback, 2 waiting to send' }));
  expect(onHistory).toHaveBeenCalledTimes(1);
});

test('with feedback turned off, Send feedback says it is not available and opens nothing', async () => {
  const { view, onSend } = show(1, true);
  expectAccessible((await view).toJSON() as never);
  // Still a button to a screen reader, marked as not available now.
  const row = screen.getByRole('button', { name: 'Send feedback, Not available right now' });
  expect(row).toBeDisabled();
  await fireEvent.press(row);
  expect(onSend).not.toHaveBeenCalled();
  // What waits on the phone can still be seen, edited or deleted.
  expect(screen.getByRole('button', { name: 'Your feedback, 1 waiting to send' })).toBeTruthy();
});
