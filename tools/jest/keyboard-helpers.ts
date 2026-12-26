import { act, fireEvent, screen } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';

/** The keyboard event each phone sends as it opens. */
export const PHONES = [
  ['ios', 'keyboardWillShow'],
  ['android', 'keyboardDidShow'],
] as const;

export type Phone = (typeof PHONES)[number][0];

/** Runs the test as this phone; `jest.restoreAllMocks()` puts it back. */
export const onPhone = (os: Phone) => jest.replaceProperty(Platform, 'OS', os);

const lay = (testID: string, y: number, height: number) =>
  fireEvent(screen.getByTestId(testID), 'layout', {
    nativeEvent: { layout: { x: 0, y, width: 390, height } },
    persist: () => undefined,
  });

const padding = (testID: string) =>
  StyleSheet.flatten(screen.getByTestId(testID).props.style).paddingBottom ?? 0;

/**
 * The room this KeyboardAvoidingView makes when a 300 point keyboard opens over an
 * 800 point screen. It fills the screen from `y` (in its parent) down to `bottom`;
 * the keyboard's top is at 500. With `resizedTo`, the window itself then shrinks and
 * the view ends there.
 */
export async function keyboardRoom(
  testID: string,
  os: Phone,
  { y = 90, bottom = 800, resizedTo }: { y?: number; bottom?: number; resizedTo?: number } = {},
): Promise<number> {
  await lay(testID, y, bottom - y);
  const show = PHONES.find(([phone]) => phone === os)![1];
  await act(async () => {
    DeviceEventEmitter.emit(show, { duration: 0, endCoordinates: { screenY: 500 } });
  });
  if (resizedTo !== undefined) await lay(testID, y, resizedTo - y);
  return padding(testID);
}
