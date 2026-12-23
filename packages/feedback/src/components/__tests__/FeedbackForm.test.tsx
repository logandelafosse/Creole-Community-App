import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TextInput } from 'react-native';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { newFeedback, type Kind, type WaitingItem } from '../../index';
import { FeedbackForm } from '../../native';
import { idMaker } from '../../__tests__/fakes';

function show(kind: Kind, initial: WaitingItem | null = null, maxTextChars = 2000) {
  const props = { onCheck: jest.fn(), onKeep: jest.fn(), onDiscard: jest.fn() };
  const view = render(
    <>
      <FeedbackForm kind={kind} initial={initial} maxTextChars={maxTextChars} {...props} />
      <PortalHost />
    </>,
  );
  return { view, ...props };
}

const checkButton = () => screen.getByRole('button', { name: 'Check before sending' });

describe('FeedbackForm, something is not working', () => {
  test('shows the fields, and hands on what was written with where in the app', async () => {
    const { view, onCheck } = show('problem');
    await view;
    expect(screen.getByRole('header', { name: "Something isn't working" })).toBeTruthy();
    expect(screen.getByText('Write in whatever language is easiest for you.')).toBeTruthy();
    // Screenshots come with FB10.
    expect(screen.queryByText('Screenshots')).toBeNull();
    expectAccessible((await view).toJSON() as never);

    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'The feed is blank');
    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Where in the app? (optional), Choose a part of the app',
      }),
    );
    await fireEvent.press(screen.getByRole('radio', { name: 'Messages' }));
    expect(
      screen.getByRole('button', { name: 'Where in the app? (optional), Messages' }),
    ).toBeTruthy();
    await fireEvent.press(checkButton());
    expect(onCheck).toHaveBeenCalledWith({
      kind: 'problem',
      text: 'The feed is blank',
      area: 'messages',
      detail: null,
    });
  });

  test('empty text shows the alert at the field, moves focus there and goes nowhere', async () => {
    const focus = jest.spyOn(TextInput.prototype, 'focus').mockImplementation(() => undefined);
    const { view, onCheck } = show('problem');
    await view;
    await fireEvent.changeText(screen.getByLabelText('What happened?'), '   ');
    await fireEvent.press(checkButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Write a few words about what happened.');
    expect(screen.getByLabelText('What happened?').props['aria-invalid']).toBe(true);
    expect(focus).toHaveBeenCalled();
    expect(onCheck).not.toHaveBeenCalled();
    // Writing clears the alert.
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Now it works');
    expect(screen.queryByRole('alert')).toBeNull();
    focus.mockRestore();
  });

  test('over the limit it shows the count and the button stays off until it fits', async () => {
    const { view, onCheck } = show('problem', null, 10);
    await view;
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'abcdefghijkl');
    expect(screen.getByText('2 characters too many. Make it shorter to continue.')).toBeTruthy();
    expect(checkButton().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(checkButton());
    expect(onCheck).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'abcdefgh');
    expect(screen.getByText('2 characters left')).toBeTruthy();
    expect(checkButton().props.accessibilityState).toMatchObject({ disabled: false });
  });

  test('Cancel with text asks to keep or discard, and sends nothing', async () => {
    const { view, onKeep, onDiscard } = show('problem');
    await view;
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'The feed is blank');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Keep what you wrote?')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(onKeep).toHaveBeenCalledWith({
      kind: 'problem',
      text: 'The feed is blank',
      area: null,
      detail: null,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  test('Cancel with nothing written leaves without asking', async () => {
    const { view, onKeep, onDiscard } = show('problem');
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Keep what you wrote?')).toBeNull();
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
  });

  test('Edit comes back with everything as it was', async () => {
    const item = newFeedback({ kind: 'problem', text: 'Blank tab', area: 'news' }, idMaker());
    const { view, onCheck } = show('problem', item);
    await view;
    expect(screen.getByLabelText('What happened?').props.value).toBe('Blank tab');
    await fireEvent.press(checkButton());
    expect(onCheck).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Blank tab', area: 'news' }),
    );
  });
});

describe('FeedbackForm, an idea', () => {
  test('asks for the idea and what it would help do, and says only the version is added', async () => {
    const { view, onCheck } = show('idea');
    await view;
    expect(screen.getByRole('header', { name: 'An idea' })).toBeTruthy();
    expect(
      screen.getByText("For ideas, only the app version is added. Your phone details aren't."),
    ).toBeTruthy();
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(checkButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Write a few words about your idea.');
    await fireEvent.changeText(screen.getByLabelText("What's your idea?"), 'Bookmarks');
    await fireEvent.changeText(
      screen.getByLabelText('What would it help you do? (optional)'),
      'Read later',
    );
    await fireEvent.press(checkButton());
    expect(onCheck).toHaveBeenCalledWith({
      kind: 'idea',
      text: 'Bookmarks',
      area: null,
      detail: 'Read later',
    });
  });
});
