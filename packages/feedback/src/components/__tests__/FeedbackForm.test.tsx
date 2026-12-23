import { err, ok, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { TextInput } from 'react-native';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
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
    // No screenshots option: a visitor, or an account that cannot attach them.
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

  test('a part set before writing (from an error screen) shows chosen, and can be changed', async () => {
    const onCheck = jest.fn();
    await render(
      <>
        <FeedbackForm
          kind="problem"
          initial={null}
          area="events"
          maxTextChars={2000}
          onCheck={onCheck}
          onKeep={jest.fn()}
          onDiscard={jest.fn()}
        />
        <PortalHost />
      </>,
    );
    expect(
      screen.getByRole('button', { name: 'Where in the app? (optional), Events' }),
    ).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Events did not load');
    await fireEvent.press(checkButton());
    expect(onCheck).toHaveBeenLastCalledWith(expect.objectContaining({ area: 'events' }));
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

  test('Keep it says where the kept item waits: Settings, or the sign-in link for a visitor', async () => {
    const { view } = show('problem');
    await view;
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'The feed is blank');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.getByText(
        'Nothing is sent. If you keep it, it waits under Your feedback in Settings.',
      ),
    ).toBeTruthy();
    await (await view).unmount();

    await render(
      <>
        <FeedbackForm
          kind="problem"
          initial={null}
          maxTextChars={2000}
          visitor
          onCheck={jest.fn()}
          onKeep={jest.fn()}
          onDiscard={jest.fn()}
        />
        <PortalHost />
      </>,
    );
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'The feed is blank');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.getByText(
        'Nothing is sent. If you keep it, it stays on this phone, and the link on the sign-in screen opens it again.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/in Settings/)).toBeNull();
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

describe('FeedbackForm, screenshots', () => {
  function withShots(list: { uri: string }[], max = 3, pick = jest.fn()) {
    const screenshots = { list, max, pick, onChange: jest.fn(), onOpen: jest.fn() };
    const props = { onCheck: jest.fn(), onKeep: jest.fn(), onDiscard: jest.fn() };
    const view = render(
      <FeedbackForm
        kind="problem"
        initial={null}
        maxTextChars={2000}
        screenshots={screenshots}
        {...props}
      />,
    );
    return { view, screenshots, ...props };
  }

  test('with none it says to add one only if it helps, and Add opens the picker', async () => {
    const pick = jest.fn(async () => ok('file:///shot.jpg'));
    const { view, screenshots } = withShots([], 3, pick);
    await view;
    expect(screen.getByText('Only if it helps show the problem.')).toBeTruthy();
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(screenshots.onChange).toHaveBeenCalledWith([{ uri: 'file:///shot.jpg' }]);
  });

  test('a closed picker adds nothing; a picker error is said at the block', async () => {
    const pick = jest
      .fn()
      .mockResolvedValueOnce(ok(null))
      .mockResolvedValueOnce(err('unreadable_image'));
    const { view, screenshots } = withShots([], 3, pick);
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    expect(screenshots.onChange).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    expect(screen.getByText("That photo couldn't be read. Try another one.")).toBeTruthy();
    expect(screenshots.onChange).not.toHaveBeenCalled();
  });

  test('a picker that answers after the form closed changes nothing', async () => {
    const later = deferred<Result<string | null>>();
    const { view, screenshots } = withShots(
      [],
      3,
      jest.fn(() => later.promise),
    );
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    // A second press while the picker is open opens nothing more.
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    await (await view).unmount();
    await act(() => later.resolve(ok('file:///late.jpg')));
    expect(screenshots.onChange).not.toHaveBeenCalled();
    expect(screenshots.pick).toHaveBeenCalledTimes(1);
  });

  test('with some it says to tap one to check it; at the most there is no Add', async () => {
    const { view, screenshots } = withShots(
      [{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }],
      2,
    );
    await view;
    expect(screen.getByText('Tap a screenshot to check it or cover private details.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Screenshot 2, check it or cover private details',
      }),
    );
    expect(screenshots.onOpen).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        text: 'Blank feed',
        screenshots: [{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }],
      }),
    );
  });

  test('the checked draft carries the screenshots', async () => {
    const { view, onCheck } = withShots([{ uri: 'file:///a.jpg' }]);
    await view;
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(checkButton());
    expect(onCheck).toHaveBeenCalledWith(
      expect.objectContaining({ screenshots: [{ uri: 'file:///a.jpg' }] }),
    );
  });

  test('without the option there is no Screenshots block', async () => {
    const { view } = show('idea');
    await view;
    expect(screen.queryByText('Screenshots')).toBeNull();
  });
});
