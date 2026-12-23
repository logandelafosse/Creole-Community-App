import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { newFeedback, type FeedbackItem, type SentItem, type WaitingItem } from '../../index';
import { FeedbackHistory } from '../../native';
import { idMaker } from '../../__tests__/fakes';

const ids = idMaker();
const waiting = (text: string, why: WaitingItem['savedWhy'], savedAt: string): WaitingItem => ({
  ...newFeedback({ kind: 'problem', text, area: 'messages' }, ids),
  savedWhy: why,
  savedAt,
});
const sent = (over: Partial<SentItem>): SentItem => ({
  id: ids(),
  kind: 'problem',
  area: 'library',
  crash: false,
  savedAt: '2026-12-20T15:00:00.000Z',
  savedWhy: 'later',
  state: 'sent',
  sentAt: '2026-12-20T15:00:00.000Z',
  reference: '7KQ-4M2',
  ...over,
});

function show(items: FeedbackItem[] | null) {
  const props = {
    onSendNow: jest.fn(),
    onEdit: jest.fn(),
    onDelete: jest.fn(),
    onNew: jest.fn(),
    onBack: jest.fn(),
  };
  const view = render(
    <>
      <FeedbackHistory items={items} {...props} />
      <PortalHost />
    </>,
  );
  return { view, ...props };
}

// Mid-day in Chicago, so the day shown is the same wherever the test runs.
const offline = waiting('The Messages tab stays blank', 'offline', '2026-12-22T18:00:00.000Z');
const later = waiting('Photos load slowly', 'later', '2026-12-21T18:00:00.000Z');
const items: FeedbackItem[] = [
  offline,
  later,
  sent({}),
  sent({ kind: 'idea', area: null, reference: '2PD-9XA', sentAt: '2026-12-12T18:00:00.000Z' }),
];

test('lists waiting items, then sent ones, and says where the list is kept', async () => {
  const { view } = show(items);
  await view;
  expect(screen.getByRole('header', { name: 'Your feedback' })).toBeTruthy();
  const headers = screen.getAllByRole('header').map((h) => h.props.accessibilityLabel ?? '');
  expect(headers.indexOf('Waiting to send')).toBeLessThan(headers.indexOf('Sent'));
  expect(screen.getByText('The Messages tab stays blank')).toBeTruthy();
  expect(screen.getByText('Saved December 22 while offline. Not sent yet.')).toBeTruthy();
  expect(screen.getByText('Photos load slowly')).toBeTruthy();
  expect(screen.getByText('Saved December 21. Not sent yet.')).toBeTruthy();
  expect(screen.getByText('This list is kept on this phone.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send new feedback' })).toBeTruthy();
  expectAccessible((await view).toJSON() as never);
});

test('a sent item shows its type, area, day and reference, and no text', async () => {
  await show(items).view;
  expect(screen.getByText("Something isn't working · Library")).toBeTruthy();
  expect(screen.getByText('Sent December 20 · Reference 7KQ-4M2')).toBeTruthy();
  // No area: the type alone.
  expect(screen.getByText('An idea')).toBeTruthy();
  expect(screen.getByText('Sent December 12 · Reference 2PD-9XA')).toBeTruthy();
  // Each waiting item has its three actions; sent items have none.
  expect(screen.getAllByRole('button', { name: 'Send now' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2);
});

test('Send now and Edit hand on the item they belong to; nothing else happens', async () => {
  const { view, onSendNow, onEdit, onDelete } = show(items);
  await view;
  await fireEvent.press(screen.getAllByRole('button', { name: 'Send now' })[1]!);
  expect(onSendNow).toHaveBeenCalledWith(later);
  await fireEvent.press(screen.getAllByRole('button', { name: 'Edit' })[0]!);
  expect(onEdit).toHaveBeenCalledWith(offline);
  expect(onDelete).not.toHaveBeenCalled();
});

test('Delete asks first; only "Delete" in the question removes the item', async () => {
  const { view, onDelete } = show(items);
  await view;
  await fireEvent.press(screen.getAllByRole('button', { name: 'Delete' })[0]!);
  expect(onDelete).not.toHaveBeenCalled();
  const ask = screen.getByRole('header', { name: 'Delete this feedback?' });
  expect(ask).toBeTruthy();
  expect(screen.getByText("It's removed from this phone and isn't sent.")).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
  expect(onDelete).not.toHaveBeenCalled();
  expect(screen.queryByRole('header', { name: 'Delete this feedback?' })).toBeNull();

  await fireEvent.press(screen.getAllByRole('button', { name: 'Delete' })[1]!);
  const buttons = screen.getAllByRole('button', { name: 'Delete' });
  // The question's Delete is the last one drawn (in the sheet).
  await fireEvent.press(buttons[buttons.length - 1]!);
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onDelete).toHaveBeenCalledWith(later);
});

test('empty: the kit empty state with "Send new feedback"', async () => {
  const { view, onNew, onBack } = show([]);
  await view;
  expect(screen.getByRole('header', { name: 'Nothing here yet' })).toBeTruthy();
  expect(screen.queryByText('Waiting to send')).toBeNull();
  expect(screen.queryByText('Sent')).toBeNull();
  const buttons = screen.getAllByRole('button', { name: 'Send new feedback' });
  expect(buttons).toHaveLength(1);
  await fireEvent.press(buttons[0]!);
  expect(onNew).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(onBack).toHaveBeenCalledTimes(1);
  expectAccessible((await view).toJSON() as never);
});

test('only waiting or only sent: just that section', async () => {
  const { view } = show([sent({})]);
  await view;
  expect(screen.queryByRole('header', { name: 'Waiting to send' })).toBeNull();
  const section = screen.getByTestId('feedback-sent');
  expect(within(section).getByText('Sent December 20 · Reference 7KQ-4M2')).toBeTruthy();
});

test('while the list is read, neither the list nor the empty state shows', async () => {
  await show(null).view;
  expect(screen.queryByText('Nothing here yet')).toBeNull();
  expect(screen.getByRole('header', { name: 'Your feedback' })).toBeTruthy();
});
