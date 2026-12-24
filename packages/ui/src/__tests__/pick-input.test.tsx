import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

import {
  clippingRisks,
  expectAccessible,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../tools/jest/a11y-helpers';
import { PickInput, PortalHost } from '../native';
import { color } from '../tokens';

const mockSize = { width: 390, height: 844, scale: 2, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockSize,
}));

// Labels here are placeholder English test strings; the kit itself holds no text.
const show = (selected: number | null = null, onPick = jest.fn()) =>
  render(
    <>
      <PickInput
        testID="size"
        label="Size"
        value=""
        placeholder="Choose or type"
        options={['Small', 'Medium', 'Large']}
        selected={selected}
        onPick={onPick}
        listTitle="Choose a size"
        cancelLabel="Cancel"
      />
      <PortalHost />
    </>,
  );

test('the field is a text field, with a named button that says whether the list is open', async () => {
  await show();
  expect(screen.getByLabelText('Size').type).toBe('TextInput');
  // The hint is in the theme's muted text colour, not the platform's paler grey.
  expect(screen.getByLabelText('Size').props.placeholderTextColor).toBe(color('muted-foreground'));
  const button = screen.getByRole('button', { name: 'Choose a size' });
  expect(button).toHaveProp('accessibilityState', expect.objectContaining({ expanded: false }));
  expectAccessible(screen.toJSON() as never);
});

test('the list marks the chosen option, and a pick gives its index and closes', async () => {
  const onPick = jest.fn();
  await show(1, onPick);
  await fireEvent.press(screen.getByTestId('size-open'));
  expect(screen.getByRole('radio', { checked: true }).props.accessibilityLabel).toBe('Medium');
  const tree = screen.toJSON() as never;
  // The dimmed backdrop also closes a sheet when pressed, but is no control (no role).
  const small = smallTouchTargets(tree).filter((el) => el.props.accessibilityRole);
  expect(small).toEqual([]);
  expect(unlabeledControls(tree)).toEqual([]);
  expect(clippingRisks(tree)).toEqual([]);
  await fireEvent.press(screen.getByRole('radio', { name: 'Large' }));
  expect(onPick).toHaveBeenCalledWith(2);
  expect(screen.queryByRole('radio')).toBeNull();
});

test('closing the list gives focus back to the button that opened it', async () => {
  const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation();
  await show();
  expect(focus).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('size-open'));
  await fireEvent.press(screen.getByRole('radio', { name: 'Large' }));
  await waitFor(() => expect(focus).toHaveBeenCalledWith(expect.anything(), 'focus'));
  expect(focus).toHaveBeenCalledTimes(1);
  focus.mockRestore();
});

test('Cancel closes the list without a pick', async () => {
  const onPick = jest.fn();
  await show(1, onPick);
  await fireEvent.press(screen.getByTestId('size-open'));
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('radio')).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
});

test('two options sit side by side, and one a row at a large text size', async () => {
  await show();
  await fireEvent.press(screen.getByTestId('size-open'));
  expect(screen.getByTestId('size-option-1').props.className).toContain('w-[49%]');
  await screen.unmount();
  mockSize.fontScale = 2;
  await show();
  await fireEvent.press(screen.getByTestId('size-open'));
  expect(screen.getByTestId('size-option-1').props.className).toContain('w-full');
  mockSize.fontScale = 1;
});
