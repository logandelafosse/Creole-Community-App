// react-native-web reads aria-* props but not accessibilityState (except its
// disabled), so a state a web screen reader must hear is given as aria-*. React
// Native's Pressable turns those props into the accessibility state on iOS and
// Android and doesn't pass them on, so this file swaps Pressable for a plain
// view to see the props the kit gives, as react-native-web would get them.
import { render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { ariaState, Button, Chip, spokenIn, SwitchRow, toggleA11y } from '../native';

jest.mock('react-native/Libraries/Components/Pressable/Pressable', () => {
  const { createElement } = jest.requireActual('react');
  const Plain = ({ children, ...props }: { children?: unknown }) =>
    createElement('PlainPressable', props, children);
  return { __esModule: true, default: Plain };
});

test('a Chip says checked and disabled with aria props', async () => {
  await render(<Chip label="Gardening" selected disabled onPress={() => {}} />);
  const chip = screen.getByLabelText('Gardening');
  expect(chip.props).toMatchObject({ 'aria-checked': true, 'aria-disabled': true });
});

test('a SwitchRow says on or off with aria-checked', async () => {
  await render(<SwitchRow label="New followers" value={false} onValueChange={() => {}} />);
  expect(screen.getByLabelText('New followers').props['aria-checked']).toBe(false);
});

test('a Button turns a state it is given into aria props, and keeps disabled', async () => {
  await render(
    <Button
      label="Going"
      accessibilityRole="switch"
      accessibilityState={{ checked: true, expanded: false }}
      disabled
      onPress={() => {}}
    />,
  );
  const button = screen.getByLabelText('Going');
  expect(button.props).toMatchObject({
    'aria-checked': true,
    'aria-expanded': false,
    'aria-disabled': true,
  });
  expect(button.props.accessibilityState).toBeUndefined();
});

test('ariaState leaves out what is not set', () => {
  expect(ariaState(undefined)).toEqual({});
  expect(ariaState({ selected: true })).toEqual({ 'aria-selected': true });
});

test('toggleA11y is a toggle button on the phone and a pressed button on the web', () => {
  expect(toggleA11y(true)).toEqual({
    accessibilityRole: 'togglebutton',
    accessibilityState: { checked: true },
  });
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  // The web has no togglebutton role: a button with aria-pressed is the toggle.
  expect(toggleA11y(false)).toEqual({ accessibilityRole: 'button', 'aria-pressed': false });
  os.restore();
});

test('spokenIn gives the language as lang on the web and accessibilityLanguage on the phone', () => {
  expect(spokenIn('lou')).toEqual({ accessibilityLanguage: 'lou' });
  expect(spokenIn(null)).toEqual({});
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  expect(spokenIn('lou')).toEqual({ lang: 'lou' });
  os.restore();
});
