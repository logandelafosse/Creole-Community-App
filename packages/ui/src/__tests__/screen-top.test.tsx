import { fireEvent, render, screen } from '@testing-library/react-native';

import { ScreenTop } from '../native';
import { smallTouchTargets } from '../../../../tools/jest/a11y-helpers';

// Placeholder English test strings; the kit holds no text of its own.
describe('ScreenTop', () => {
  test('the title is the screen header', async () => {
    await render(<ScreenTop title="Group" />);
    expect(screen.getByRole('header', { name: 'Group' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('Back is a named round button that goes back', async () => {
    const onBack = jest.fn();
    await render(<ScreenTop title="Group" onBack={onBack} backLabel="Back" backTestID="back" />);
    const back = screen.getByRole('button', { name: 'Back' });
    expect(String(back.props.className)).toContain('rounded-full bg-card');
    fireEvent.press(back);
    expect(onBack).toHaveBeenCalled();
  });

  test('an action sits at the end as a text button', async () => {
    const onPress = jest.fn();
    await render(<ScreenTop title="New post" action={{ label: 'Cancel', onPress }} />);
    fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onPress).toHaveBeenCalled();
  });

  test('every button is at least 44 points', async () => {
    const { toJSON } = await render(
      <ScreenTop
        title="Chat"
        onBack={() => {}}
        backLabel="Back"
        action={{ label: 'Leave chat', onPress: () => {} }}
      />,
    );
    expect(smallTouchTargets(toJSON())).toEqual([]);
  });
});
