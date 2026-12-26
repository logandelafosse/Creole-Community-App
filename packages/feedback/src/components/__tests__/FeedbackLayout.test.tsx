import { render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { keyboardRoom, onPhone, PHONES } from '../../../../../tools/jest/keyboard-helpers';
import { FeedbackLayout } from '../FeedbackLayout';

afterEach(() => jest.restoreAllMocks());

test.each(PHONES)('%s: the main button at the bottom moves above the keyboard', async (os) => {
  onPhone(os);
  await render(
    <FeedbackLayout top={<Text>Top</Text>} footer={<Text>Check before sending</Text>}>
      <Text>Field</Text>
    </FeedbackLayout>,
  );
  expect(await keyboardRoom('feedback-keyboard', os)).toBe(300);
});
