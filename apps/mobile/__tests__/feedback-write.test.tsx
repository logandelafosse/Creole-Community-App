import {
  createFeedbackStore,
  dropHeldFeedback,
  feedbackItemsKey,
  feedbackOwner,
  heldFeedback,
  holdFeedback,
  newFeedback,
} from '@kv/feedback';
import { ok, type Client } from '@kv/kernel';
import { discardPhotoFiles, uploadFromDevice } from '@kv/media/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { PortalHost } from '@kv/ui/native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Image, Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

// A signed-in member; the settings read gives the server's limit. The gate
// read is empty (no access state) unless a test sets one.
let mockGate: Record<string, unknown>[] = [];
let mockShotsOn = true;
let mockUsed = 0;
const mockRpc = jest.fn(async (name: string) =>
  name === 'get_gate'
    ? ok(mockGate)
    : name === 'feedback_quota'
      ? ok([{ daily_limit: 5, used: mockUsed, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }])
      : name === 'feedback_settings'
        ? ok([
            {
              enabled: true,
              visitor_enabled: true,
              attach_member_code: true,
              screenshots_enabled: mockShotsOn,
              max_text_chars: 2000,
              max_screenshots: 2,
              crash_exception: true,
            },
          ])
        : ok([]),
);
const mockInvoke = jest.fn();
const mockClient = {
  rpc: mockRpc,
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'a1' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
} as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
const mockDecision = { kind: 'app' };
jest.mock('@/gate/appGate', () => ({ useGateDecision: () => mockDecision }));
let mockIds = 0;
jest.mock('expo-crypto', () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
}));
let mockPicked: string[] = [];
jest.mock('@kv/media/native', () => ({
  pickPhoto: jest.fn(async () => ({ ok: true, value: mockPicked.shift() ?? null })),
  uploadFromDevice: jest.fn(),
  cropPhoto: jest.fn(async () => ({ ok: true, value: 'file:///cropped.jpg' })),
  discardPhotoFiles: jest.fn(),
}));
const discarded = () =>
  jest
    .mocked(discardPhotoFiles)
    .mock.calls.flatMap(([uris]) => uris)
    .sort();
jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async () => 'file:///covered.jpg'),
}));
const active = [{ state: 'active', rules_version_due: null, ui_language: 'en' }];

// The root layout's stack and portal, without its start-up work.
function Root() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}

function Review() {
  return <Text>review stand-in</Text>;
}

function Sent() {
  return <Text>sent stand-in</Text>;
}

/** Opens url; with realReview, Review is the app's own screen, which sends. */
async function open(url: string, realReview = false) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      'feedback/index': require('../app/feedback/index').default,
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': realReview ? require('../app/feedback/review').default : Review,
      'feedback/screenshot': require('../app/feedback/screenshot').default,
      'feedback/sent': Sent,
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

// A finger dragged over the picture on "Check your screenshot".
let stamp = 0;
function touch(x: number, y: number, from: { x: number; y: number }) {
  stamp += 10;
  const bank = {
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
  };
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
      touchBank: [bank],
    },
  };
}
async function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  const area = screen.getByTestId('screenshot-drawing', { includeHiddenElements: true });
  await fireEvent(area, 'responderGrant', touch(from.x, from.y, from));
  await fireEvent(area, 'responderMove', touch(to.x, to.y, from));
  await fireEvent(area, 'responderRelease', touch(to.x, to.y, from));
}

const thumbnail = (n: number) =>
  screen.findByRole('button', { name: `Screenshot ${n}, check it or cover private details` });

beforeEach(() => {
  mockGate = [];
  mockShotsOn = true;
  mockUsed = 0;
  mockPicked = [];
  jest.spyOn(Image, 'getSize').mockImplementation((_uri, done) => done(1080, 2400));
  mockData.clear();
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(ok({ reference: '7KQ-4M2' }));
  jest.mocked(uploadFromDevice).mockReset();
  jest.mocked(discardPhotoFiles).mockClear();
  dropHeldFeedback();
});

test('Choose opens the form for the kind, which hands its item to Review without sending', async () => {
  await open('/feedback');
  expectAccessible(screen.toJSON() as never);
  await fireEvent.press(
    await screen.findByRole('button', {
      name: "Something isn't working, A crash, an error, or a screen that looks wrong",
    }),
  );
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  expect(await screen.findByText('review stand-in')).toBeTruthy();
  expect(heldFeedback('a1')).toMatchObject({
    kind: 'problem',
    text: 'Blank feed',
    state: 'waiting',
  });
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(mockData.size).toBe(0);
});

test('at the daily limit Choose says so and opens neither form', async () => {
  mockUsed = 5;
  await open('/feedback');
  expect(await screen.findByText("You've sent feedback 5 times today")).toBeTruthy();
  await fireEvent.press(
    screen.getByRole('button', { name: "Something isn't working, Available again tomorrow" }),
  );
  expect(screen.queryByLabelText('What happened?')).toBeNull();
  expect(mockRpc).toHaveBeenCalledWith('feedback_quota', {});
});

test('under the limit Choose reads the quota and offers both types', async () => {
  mockUsed = 4;
  await open('/feedback');
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('feedback_quota', {}));
  expect(
    screen.getByRole('button', {
      name: "Something isn't working, A crash, an error, or a screen that looks wrong",
    }).props.accessibilityState,
  ).not.toMatchObject({ disabled: true });
});

test('an idea opens by its param', async () => {
  await open('/feedback/write?kind=idea');
  expect(await screen.findByLabelText("What's your idea?")).toBeTruthy();
});

test('Cancel, then Keep it, saves the item as waiting for later on this phone', async () => {
  await open('/feedback/write?kind=problem');
  await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
  await waitFor(async () =>
    expect(await createFeedbackStore(mockStorage).list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', savedWhy: 'later', text: 'Blank feed' }),
    ]),
  );
  expect(mockData.has(feedbackItemsKey('a1'))).toBe(true);
  expect(mockInvoke).not.toHaveBeenCalled();
});

describe('screenshots', () => {
  test('Cancel, then Discard, deletes the screenshot files it picked', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg', 'file:///b.jpg'];
    await open('/feedback/write?kind=problem');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await thumbnail(2);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(discarded()).toEqual(['file:///a.jpg', 'file:///b.jpg']));
    expect(mockData.size).toBe(0);
  });

  test('Discard on a saved item deletes its files, those taken off it in this edit too', async () => {
    mockGate = active;
    const makeId = () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`;
    const saved = newFeedback(
      {
        kind: 'problem',
        text: 'Blank feed',
        screenshots: [{ uri: 'file:///s1.jpg' }, { uri: 'file:///s2.jpg', mediaId: 'm2' }],
      },
      makeId,
    );
    await createFeedbackStore(mockStorage).save(feedbackOwner('a1'), saved, 'later');
    // Edit from the history, with the first screenshot already removed.
    holdFeedback('a1', { ...saved, screenshots: [{ uri: 'file:///s2.jpg', mediaId: 'm2' }] });
    mockPicked = ['file:///n1.jpg'];
    await open('/feedback/write?kind=problem');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await thumbnail(2);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() =>
      expect([...new Set(discarded())]).toEqual([
        'file:///n1.jpg',
        'file:///s1.jpg',
        'file:///s2.jpg',
      ]),
    );
    expect(await createFeedbackStore(mockStorage).list('a1')).toEqual([]);
  });

  test('Keep it deletes no screenshot file', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg'];
    await open('/feedback/write?kind=problem');
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await thumbnail(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    await waitFor(async () =>
      expect(await createFeedbackStore(mockStorage).list('a1')).toHaveLength(1),
    );
    expect(discardPhotoFiles).not.toHaveBeenCalled();
  });

  test('an active member adds screenshots up to the most, checks one, and Review gets them', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg', 'file:///b.jpg'];
    await open('/feedback/write?kind=problem');
    expect(await screen.findByText('Only if it helps show the problem.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    // Two is the most here: Add is gone.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull(),
    );
    expect(screen.getByText('Tap a screenshot to check it or cover private details.')).toBeTruthy();
    expectAccessible(screen.toJSON() as never);

    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(
      screen.getByRole('button', { name: 'Screenshot 1, check it or cover private details' }),
    );
    expect(await screen.findByRole('header', { name: 'Check your screenshot' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));

    // Back on the form, with what was written and the other screenshot.
    expect(await screen.findByDisplayValue('Blank feed')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Screenshot 2, check it or cover private details' }),
      ).toBeNull(),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
    expect(await screen.findByText('review stand-in')).toBeTruthy();
    expect(heldFeedback('a1')).toMatchObject({
      text: 'Blank feed',
      screenshots: [{ uri: 'file:///b.jpg' }],
    });
    // Nothing is uploaded or sent before the press on Review.
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('Done on the check screen keeps the screenshot as it was', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg'];
    await open('/feedback/write?kind=idea');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Screenshot 1, check it or cover private details',
      }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Done' }));
    expect(
      await screen.findByRole('button', {
        name: 'Screenshot 1, check it or cover private details',
      }),
    ).toBeTruthy();
  });

  test.each([
    [
      'an account at the gate',
      [{ state: 'pending_rules', rules_version_due: 1, ui_language: 'en' }],
      true,
    ],
    [
      'a suspended account',
      [{ state: 'suspended', rules_version_due: null, ui_language: 'en' }],
      true,
    ],
    ['an active member, with screenshots off', active, false],
  ])('%s gets the form without the Screenshots block', async (_who, gate, on) => {
    mockGate = gate;
    mockShotsOn = on;
    await open('/feedback/write?kind=problem');
    expect(await screen.findByLabelText('What happened?')).toBeTruthy();
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_gate', {}));
    expect(screen.queryByText('Screenshots')).toBeNull();
  });

  test('an account that may not attach still sees the screenshots on its item, to remove them', async () => {
    mockGate = [{ state: 'pending_rules', rules_version_due: 1, ui_language: 'en' }];
    holdFeedback(
      'a1',
      newFeedback(
        { kind: 'problem', text: 'Blank feed', screenshots: [{ uri: 'file:///a.jpg' }] },
        () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
      ),
    );
    await open('/feedback/write?kind=problem');
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_gate', {}));
    const thumb = await screen.findByRole('button', {
      name: 'Screenshot 1, check it or cover private details',
    });
    expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull();
    await fireEvent.press(thumb);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Screenshots')).toBeNull());
    expect(heldFeedback('a1')?.screenshots).toEqual([]);
  });

  test('a cover is kept at once: leaving by Back, then sending, uploads only the covered file', async () => {
    mockGate = active;
    mockPicked = ['file:///a.jpg'];
    jest.mocked(uploadFromDevice).mockResolvedValue(ok('media-covered'));
    await open('/feedback/write?kind=problem', true);
    await fireEvent.changeText(await screen.findByLabelText('What happened?'), 'Blank feed');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add a screenshot' }));
    await fireEvent.press(await thumbnail(1));
    await fireEvent.press(await screen.findByRole('button', { name: /^Cover a part/ }));
    await drag({ x: 10, y: 10 }, { x: 110, y: 60 });
    await fireEvent.press(screen.getByRole('button', { name: 'Cover these' }));
    await waitFor(() =>
      expect(heldFeedback('a1')?.screenshots).toEqual([{ uri: 'file:///covered.jpg' }]),
    );
    // Back, not Done: the covered file is what Write and Review now have.
    await act(async () => router.back());
    await fireEvent.press(await screen.findByRole('button', { name: 'Check before sending' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
    expect(await screen.findByText('sent stand-in')).toBeTruthy();
    expect(jest.mocked(uploadFromDevice).mock.calls).toEqual([
      [mockClient, 'file:///covered.jpg', 'feedback'],
    ]);
    expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-covered'] });
  });

  test('cropping a screenshot already uploaded drops its old id, so the cropped file goes up', async () => {
    mockGate = active;
    jest.mocked(uploadFromDevice).mockResolvedValue(ok('media-cropped'));
    holdFeedback(
      'a1',
      newFeedback(
        {
          kind: 'problem',
          text: 'Blank feed',
          screenshots: [{ uri: 'file:///a.jpg', mediaId: 'media-old' }],
        },
        () => `00000000-0000-4000-8000-${String(++mockIds).padStart(12, '0')}`,
      ),
    );
    await open('/feedback/write?kind=problem', true);
    await fireEvent.press(await thumbnail(1));
    await fireEvent.press(await screen.findByRole('button', { name: /^Crop/ }));
    await drag({ x: 0, y: 100 }, { x: 300, y: 400 });
    await fireEvent.press(screen.getByRole('button', { name: 'Crop to this' }));
    await waitFor(() =>
      expect(heldFeedback('a1')?.screenshots).toEqual([{ uri: 'file:///cropped.jpg' }]),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Check before sending' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
    expect(await screen.findByText('sent stand-in')).toBeTruthy();
    expect(jest.mocked(uploadFromDevice).mock.calls).toEqual([
      [mockClient, 'file:///cropped.jpg', 'feedback'],
    ]);
    expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-cropped'] });
  });

  test('the check screen with nothing held goes back to the start', async () => {
    await open('/feedback/screenshot?n=0');
    expect(
      await screen.findByRole('button', {
        name: "Something isn't working, A crash, an error, or a screen that looks wrong",
      }),
    ).toBeTruthy();
  });
});
