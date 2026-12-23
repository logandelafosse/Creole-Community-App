import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Image } from 'react-native';
import type { JsonElement } from 'test-renderer';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import { dragBox, inPixels } from '../../index';
import { CheckScreenshot } from '../../native';
import { exposedIcons } from './icons';

const mockCapture = jest.fn(async (_view: unknown, _options: unknown) => 'file:///covered.jpg');
jest.mock('react-native-view-shot', () => ({
  captureRef: (view: unknown, options: unknown) => mockCapture(view, options),
}));
const mockCrop = jest.fn(async (_uri: string, _rect: unknown) => ({
  ok: true,
  value: 'file:///cropped.jpg',
}));
jest.mock('@kv/media/native', () => ({
  cropPhoto: (uri: string, rect: unknown) => mockCrop(uri, rect),
  uploadFromDevice: jest.fn(),
}));

type SizeDone = (width: number, height: number) => void;
let sizes: { uri: string; done: SizeDone; fail?: (error: unknown) => void }[] = [];

beforeEach(() => {
  sizes = [];
  mockCapture.mockClear();
  mockCrop.mockClear();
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

// A finger on the picture: the touch history PanResponder reads.
let stamp = 0;
function touch(x: number, y: number, from: { x: number; y: number }) {
  stamp += 10;
  return {
    nativeEvent: {
      locationX: x,
      locationY: y,
      pageX: x,
      pageY: y,
      touches: [],
      changedTouches: [],
    },
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: stamp,
      touchBank: [
        {
          touchActive: true,
          startPageX: from.x,
          startPageY: from.y,
          startTimeStamp: 0,
          currentPageX: x,
          currentPageY: y,
          currentTimeStamp: stamp,
          previousPageX: from.x,
          previousPageY: from.y,
          previousTimeStamp: stamp - 10,
        },
      ],
    },
  };
}

async function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  const area = screen.getByTestId('screenshot-drawing', { includeHiddenElements: true });
  await fireEvent(area, 'responderGrant', touch(from.x, from.y, from));
  await fireEvent(area, 'responderMove', touch(to.x, to.y, from));
  await fireEvent(area, 'responderRelease', touch(to.x, to.y, from));
}

// The picture is 1080 by 2400, shown at 300 by 667 on the test screen.
const SHOWN = { width: 300, height: 667 };
const SIZE = { width: 1080, height: 2400 };

async function shownAt(uri = 'file:///shot.jpg') {
  const opened = show(uri);
  await opened.view;
  await act(async () => sizes.find((s) => s.uri === uri)?.done(SIZE.width, SIZE.height));
  return opened;
}

describe('Cover a part', () => {
  test('a drag draws a cover; saving keeps a new picture with it, and Done hands that back', async () => {
    const { props } = await shownAt();
    await fireEvent.press(screen.getByRole('button', { name: /^Cover a part/ }));
    expect(screen.getByText('Drag across each part to cover it.')).toBeTruthy();
    // Done waits until the cover is saved or cancelled.
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await drag({ x: 10, y: 10 }, { x: 110, y: 60 });
    expect(screen.getByTestId('screenshot-cover-0').props.style).toMatchObject({
      left: 10,
      top: 10,
      width: 100,
      height: 50,
    });
    expectAccessible(screen.toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Cover these' }));
    // The picture with its covers is captured to a new file.
    expect(mockCapture).toHaveBeenCalledTimes(1);
    await act(async () => sizes.find((s) => s.uri === 'file:///covered.jpg')?.done(1080, 2400));
    expect(screen.queryByTestId('screenshot-cover-0')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(props.onDone).toHaveBeenCalledWith('file:///covered.jpg');
  });

  test('a tap is not a cover, and Cancel leaves the picture as it was', async () => {
    const { props } = await shownAt();
    await fireEvent.press(screen.getByRole('button', { name: /^Cover a part/ }));
    await drag({ x: 10, y: 10 }, { x: 12, y: 11 });
    expect(screen.queryByTestId('screenshot-cover-0')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cover these' })).toBeDisabled();
    await drag({ x: 10, y: 10 }, { x: 110, y: 60 });
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('screenshot-cover-0')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(props.onDone).toHaveBeenCalledWith('file:///shot.jpg');
    expect(mockCapture).not.toHaveBeenCalled();
  });

  test('a cover that fails says so and keeps the picture; trying again works', async () => {
    mockCapture.mockRejectedValueOnce(new Error('no view'));
    await shownAt();
    await fireEvent.press(screen.getByRole('button', { name: /^Cover a part/ }));
    await drag({ x: 10, y: 10 }, { x: 110, y: 60 });
    await fireEvent.press(screen.getByRole('button', { name: 'Cover these' }));
    expect(await screen.findByText("That photo couldn't be read. Try another one.")).toBeTruthy();
    expect(screen.getByTestId('screenshot-cover-0')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cover these' }));
    expect(mockCapture).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("That photo couldn't be read. Try another one.")).toBeNull();
  });

  test('a cover that finishes after the screen closed changes nothing', async () => {
    const later = deferred<string>();
    mockCapture.mockReturnValueOnce(later.promise);
    const { view, props } = await shownAt();
    await fireEvent.press(screen.getByRole('button', { name: /^Cover a part/ }));
    await drag({ x: 10, y: 10 }, { x: 110, y: 60 });
    await fireEvent.press(screen.getByRole('button', { name: 'Cover these' }));
    await (await view).unmount();
    await act(() => later.resolve('file:///late.jpg'));
    expect(props.onDone).not.toHaveBeenCalled();
  });
});

describe('Crop', () => {
  test('the drawn part is cropped from the picture, in its own pixels', async () => {
    const { props } = await shownAt();
    await fireEvent.press(screen.getByRole('button', { name: /^Crop/ }));
    expect(screen.getByText('Drag across the part to keep.')).toBeTruthy();
    await drag({ x: 0, y: 100 }, { x: 300, y: 400 });
    await fireEvent.press(screen.getByRole('button', { name: 'Crop to this' }));
    const box = dragBox({ x: 0, y: 100 }, { x: 300, y: 400 }, SHOWN);
    expect(mockCrop).toHaveBeenCalledWith('file:///shot.jpg', inPixels(box!, SIZE));
    expect(mockCrop.mock.calls[0]?.[1]).toMatchObject({ originX: 0, width: 1080 });
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(props.onDone).toHaveBeenCalledWith('file:///cropped.jpg');
  });
});

test('Cover and Crop tell a screen reader they need a drag, and that Remove is the other way', async () => {
  await shownAt();
  expect(
    screen.getByRole('button', {
      name: 'Cover a part. This needs sight and a drag on the picture. With a screen reader, use Remove instead.',
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', {
      name: 'Crop. This needs sight and a drag on the picture. With a screen reader, use Remove instead.',
    }),
  ).toBeTruthy();
});
