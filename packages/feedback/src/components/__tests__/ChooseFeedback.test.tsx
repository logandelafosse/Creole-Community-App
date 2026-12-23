import { fireEvent, render, screen } from '@testing-library/react-native';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { ChooseFeedback } from '../../native';

test('offers the two kinds, points to Report for content, and says what comes next', async () => {
  const onChoose = jest.fn();
  const onBack = jest.fn();
  const view = await render(<ChooseFeedback onChoose={onChoose} onBack={onBack} />);
  expect(
    screen.getByRole('header', { name: 'What would you like to tell the team?' }),
  ).toBeTruthy();
  expect(screen.getByText('About a post, message or member?')).toBeTruthy();
  expect(
    screen.getByText(
      "Use Report on that post or profile instead. It goes to the community's moderators, who can act on it.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("You'll see exactly what gets sent before it goes.")).toBeTruthy();
  // The note is text, not a link.
  expect(screen.queryByRole('link')).toBeNull();
  expectAccessible(view.toJSON() as never);

  await fireEvent.press(
    screen.getByRole('button', {
      name: "Something isn't working, A crash, an error, or a screen that looks wrong",
    }),
  );
  expect(onChoose).toHaveBeenLastCalledWith('problem');
  await fireEvent.press(
    screen.getByRole('button', { name: "An idea, Something you'd like the app to do" }),
  );
  expect(onChoose).toHaveBeenLastCalledWith('idea');
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(onBack).toHaveBeenCalledTimes(1);
});
