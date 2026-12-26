import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { keyboardRoom, onPhone, PHONES } from '../../../../tools/jest/keyboard-helpers';
import { FormScroll, KeyboardRoom } from '../native';

afterEach(() => jest.restoreAllMocks());

const form = () =>
  render(
    <FormScroll testID="form" keyboardShouldPersistTaps="handled">
      <Text>Last field</Text>
    </FormScroll>,
  );

// The room is made once on each phone: the scroll view's insets on iOS (a prop
// Android ignores), padding on Android.
test.each(PHONES)('%s: a form makes room for the keyboard once', async (os) => {
  onPhone(os);
  await form();
  const scroll = screen.getByTestId('form');
  expect(scroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
  expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
  expect(await keyboardRoom('form-room', os)).toBe(os === 'android' ? 300 : 0);
});

test('a phone that shrinks the window for the keyboard gets no more room on top', async () => {
  onPhone('android');
  await form();
  expect(await keyboardRoom('form-room', 'android', { resizedTo: 500 })).toBe(0);
});

test('a header above the room counts, and so does a tab bar below it', async () => {
  onPhone('android');
  await render(
    <KeyboardRoom testID="room" headerHeight={90}>
      <Text>Results</Text>
    </KeyboardRoom>,
  );
  // From 90 to 740 on the screen, but the room knows its place under the header only.
  expect(await keyboardRoom('room', 'android', { y: 0, bottom: 650 })).toBe(240);
});
