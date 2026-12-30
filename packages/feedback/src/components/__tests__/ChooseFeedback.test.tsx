import { fireEvent, render, screen } from '@testing-library/react-native';
import type { JsonElement } from 'test-renderer';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { ChooseFeedback } from '../../native';
import { exposedIcons } from './icons';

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
  expect(
    screen.getByText(
      "What you send goes on GitHub, where everyone can read it, without your name. You'll see all of it before it goes.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/^Found a way to see or do something that should be private\?/),
  ).toBeTruthy();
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

describe('at the daily limit', () => {
  test('says how many were sent today, and both types are off until tomorrow', async () => {
    const onChoose = jest.fn();
    const view = await render(<ChooseFeedback onChoose={onChoose} onBack={jest.fn()} limit={5} />);
    expect(screen.getByText("You've sent feedback 5 times today")).toBeTruthy();
    expect(
      screen.getByText('You can send more tomorrow. Anything you write now is saved until then.'),
    ).toBeTruthy();
    const problem = screen.getByRole('button', {
      name: "Something isn't working, Available again tomorrow",
    });
    const idea = screen.getByRole('button', { name: 'An idea, Available again tomorrow' });
    for (const kind of [problem, idea]) {
      expect(kind.props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(kind);
    }
    expect(onChoose).not.toHaveBeenCalled();
    // The app-crash way round the limit is not offered yet (open decision 4).
    expect(screen.queryByText('The app keeps closing? Tell us anyway')).toBeNull();
    expectAccessible(view.toJSON() as never);
    expect(exposedIcons(view.toJSON() as JsonElement)).toBe(0);
  });

  test('one sent today reads "once"', async () => {
    await render(<ChooseFeedback onChoose={jest.fn()} onBack={jest.fn()} limit={1} />);
    expect(screen.getByText("You've sent feedback once today")).toBeTruthy();
  });
});
