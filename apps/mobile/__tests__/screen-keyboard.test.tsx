import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform, StyleSheet, Text } from 'react-native';

import { Placeholder } from '@/components/Placeholder';

afterEach(() => jest.restoreAllMocks());

const padding = () =>
  StyleSheet.flatten(screen.getByTestId('screen-keyboard').props.style).paddingBottom ?? 0;

// The room is made once on each phone: the scroll view's insets on iOS (a prop
// Android ignores), padding on Android.
test.each([
  ['ios', 'keyboardWillShow', 0],
  ['android', 'keyboardDidShow', 300],
] as const)('%s: a form screen makes room for the keyboard once', async (os, show, room) => {
  jest.replaceProperty(Platform, 'OS', os);
  await render(
    <Placeholder title={{ k: 'screens.settings.title' }}>
      <Text>Last field</Text>
    </Placeholder>,
  );
  expect(screen.getByTestId('screen-scroll').props.automaticallyAdjustKeyboardInsets).toBe(true);
  // The scrolling part of an 800 point screen, under the screen's top.
  await fireEvent(screen.getByTestId('screen-keyboard'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 90, width: 390, height: 710 } },
    persist: () => undefined,
  });
  await act(async () => {
    DeviceEventEmitter.emit(show, { duration: 0, endCoordinates: { screenY: 500 } });
  });
  expect(padding()).toBe(room);
});
