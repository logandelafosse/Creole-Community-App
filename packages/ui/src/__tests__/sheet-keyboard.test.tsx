import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';

import { Button, Input, PortalHost, Sheet } from '../native';

afterEach(() => jest.restoreAllMocks());

const lifted = () =>
  StyleSheet.flatten(screen.getByTestId('sheet-keyboard').props.style).paddingBottom ?? 0;

/** The keyboard's top edge at `screenY`, as each phone tells it. */
const keyboard = async (event: string, screenY: number) => {
  await act(async () => {
    DeviceEventEmitter.emit(event, { duration: 0, endCoordinates: { screenY } });
  });
};

// What a phone draws can't be seen here; this checks the room the sheet makes.
test.each([
  ['ios', 'keyboardWillShow', 'keyboardWillHide'],
  ['android', 'keyboardDidShow', 'keyboardDidHide'],
] as const)('%s: a sheet moves above the keyboard and back', async (os, show, hide) => {
  jest.replaceProperty(Platform, 'OS', os);
  await render(
    <>
      <Sheet open onOpenChange={jest.fn()} title="Edit" scrolls>
        <Input label="Text" />
        <Button label="Save" />
      </Sheet>
      <PortalHost />
    </>,
  );
  // An 800 point screen; the sheet's room starts below the status bar.
  await fireEvent(screen.getByTestId('sheet-keyboard'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 64, width: 390, height: 736 } },
    persist: () => undefined,
  });
  expect(lifted()).toBe(0);
  await keyboard(show, 500);
  expect(lifted()).toBe(300);
  await keyboard(hide, 800);
  expect(lifted()).toBe(0);
});

test('a tall sheet gives a list its own room, on the ground of a screen', async () => {
  await render(
    <>
      <Sheet open onOpenChange={jest.fn()} title="Comments" tall>
        <Button label="Send" variant="secondary" />
      </Sheet>
      <PortalHost />
    </>,
  );
  // No scrolling part of the sheet's own around the list, and not a card: a white button there.
  expect(screen.queryByTestId('sheet-scroll')).toBeNull();
  expect(screen.getByRole('button', { name: 'Send' }).props.className).toContain('bg-card');
});

test('a tap on a button counts while the keyboard is up', async () => {
  await render(
    <>
      <Sheet open onOpenChange={jest.fn()} title="Edit" scrolls>
        <Button label="Save" />
      </Sheet>
      <PortalHost />
    </>,
  );
  expect(screen.getByTestId('sheet-scroll').props.keyboardShouldPersistTaps).toBe('handled');
});

test('the room beside the panel lets taps through to the scrim, which closes the sheet', async () => {
  await render(
    <>
      <Sheet open onOpenChange={jest.fn()} title="Edit">
        <Button label="Save" />
      </Sheet>
      <PortalHost />
    </>,
  );
  expect(screen.getByTestId('sheet-keyboard').props.pointerEvents).toBe('box-none');
});
