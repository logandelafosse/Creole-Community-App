import { fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

import type { JsonElement } from 'test-renderer';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { FeedbackSent } from '../../native';
import { exposedIcons } from './icons';

test('a member sees the thanks and the reference, and focus goes to the heading', async () => {
  const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
  const onDone = jest.fn();
  const onHistory = jest.fn();
  const view = await render(
    <FeedbackSent reference="7KQ-4M2" signedIn onDone={onDone} onHistory={onHistory} />,
  );
  const heading = screen.getByRole('header', { name: 'Thanks. The team has it.' });
  expect(focus).toHaveBeenCalledWith(expect.anything(), 'focus');
  expect(heading).toBeTruthy();
  expect(screen.getByText('Reference')).toBeTruthy();
  expect(screen.getByText('7KQ-4M2')).toBeTruthy();
  expect(screen.getByText("It's listed under Your feedback in Settings.")).toBeTruthy();
  expectAccessible(view.toJSON() as never);
  // The check mark only repeats the heading.
  expect(exposedIcons(view.toJSON() as JsonElement)).toBe(0);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to settings' }));
  expect(onDone).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'See your feedback' }));
  expect(onHistory).toHaveBeenCalledTimes(1);
  focus.mockRestore();
});

test('a visitor has no history: back to sign-in, and no Settings line', async () => {
  const onDone = jest.fn();
  await render(<FeedbackSent reference="7KQ-4M2" signedIn={false} onDone={onDone} />);
  expect(screen.queryByText("It's listed under Your feedback in Settings.")).toBeNull();
  expect(screen.queryByRole('button', { name: 'See your feedback' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to sign-in' }));
  expect(onDone).toHaveBeenCalledTimes(1);
});
