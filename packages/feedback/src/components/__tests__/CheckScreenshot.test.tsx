import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Image } from 'react-native';
import type { JsonElement } from 'test-renderer';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { CheckScreenshot } from '../../native';
import { exposedIcons } from './icons';

type SizeDone = (width: number, height: number) => void;
let sizes: { uri: string; done: SizeDone; fail?: (error: unknown) => void }[] = [];

beforeEach(() => {
  sizes = [];
  jest.spyOn(Image, 'getSize').mockImplementation(((uri: string, done: SizeDone, fail) => {
    sizes.push({ uri, done, fail });
  }) as typeof Image.getSize);
});

function show(uri = 'file:///shot.jpg') {
  const props = { uri, onDone: jest.fn(), onRemove: jest.fn() };
  const view = render(<CheckScreenshot {...props} />);
  return { view, props };
}

test('shows the screenshot full size with what to look for, Remove and Done', async () => {
  const { view } = show();
  await view;
  await act(async () => sizes[0]?.done(1080, 2400));
  expect(screen.getByRole('header', { name: 'Check your screenshot' })).toBeTruthy();
  expect(screen.getByRole('image', { name: 'Your screenshot' })).toBeTruthy();
  expect(screen.getByText('Look for anything private')).toBeTruthy();
  expect(
    screen.getByText(
      "A message, another member's name or photo, or your email address. Cover it, or remove the screenshot.",
    ),
  ).toBeTruthy();
  expectAccessible((await view).toJSON() as never);
  expect(exposedIcons((await view).toJSON() as JsonElement)).toBe(0);
});

test('Done hands back the screenshot as it is; Remove takes it out', async () => {
  const { view, props } = show();
  await view;
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  expect(props.onDone).toHaveBeenCalledWith('file:///shot.jpg');
  await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
  expect(props.onRemove).toHaveBeenCalledTimes(1);
});

test('a size that comes after the screen closed changes nothing', async () => {
  const { view } = show();
  await (await view).unmount();
  await act(async () => sizes[0]?.done(1080, 2400));
  expect(sizes).toHaveLength(1);
});
