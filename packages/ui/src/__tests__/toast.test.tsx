import { act, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';

import { Toast } from '../native';

const message = 'Placeholder message';

/** Lets the Reduce Motion answer arrive, then runs `ms` of timers and animation. */
const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('shows nothing without a message', async () => {
  await render(<Toast message={null} onDone={() => {}} bottom={60} />);
  expect(screen.queryByTestId('toast')).toBeNull();
});

test('shows the message, then leaves on its own', async () => {
  const onDone = jest.fn();
  await render(<Toast message={message} onDone={onDone} bottom={60} showMs={5000} />);
  await pass(4900);
  expect(screen.getByText(message)).toBeTruthy();
  expect(onDone).not.toHaveBeenCalled();
  await pass(1000);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('with Reduce Motion on it still shows for the whole time and leaves', async () => {
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  const onDone = jest.fn();
  await render(<Toast message={message} onDone={onDone} bottom={60} showMs={5000} />);
  await pass(4900);
  expect(onDone).not.toHaveBeenCalled();
  await pass(200);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('a toast taken away early never calls onDone', async () => {
  const onDone = jest.fn();
  const { rerender, unmount } = await render(
    <Toast message={message} onDone={onDone} bottom={60} showMs={5000} />,
  );
  await pass(1000);
  await rerender(<Toast message={null} onDone={onDone} bottom={60} showMs={5000} />);
  await pass(10_000);
  expect(onDone).not.toHaveBeenCalled();
  await rerender(<Toast message={message} onDone={onDone} bottom={60} showMs={5000} />);
  await unmount();
  await pass(10_000);
  expect(onDone).not.toHaveBeenCalled();
});

test('taps go through it, and a screen reader hears it', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  expect(Platform.OS).toBe('ios');
  await render(<Toast message={message} onDone={() => {}} bottom={60} />);
  expect(screen.getByTestId('toast').parent!.props).toMatchObject({
    pointerEvents: 'none',
    accessibilityLiveRegion: 'polite',
  });
  expect(say).toHaveBeenCalledWith(message);
});
