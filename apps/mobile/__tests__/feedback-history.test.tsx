import {
  createFeedbackStore,
  dropHeldFeedback,
  feedbackItemsKey,
  feedbackOwner,
  newFeedback,
  type WaitingItem,
} from '@kv/feedback';
import { ok, type Client } from '@kv/kernel';
import { discardPhotoFiles } from '@kv/media/native';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

let mockAccount: string | null = 'a1';
const mockInvoke = jest.fn(
  async (_name: string, _body: Record<string, unknown>): Promise<unknown> =>
    ok({ reference: '7KQ-4M2' }),
);
const mockClient = {
  rpc: jest.fn(async () => ok([])),
  invoke: mockInvoke,
  auth: {
    getSession: async () => ({
      data: { session: mockAccount ? { user: { id: mockAccount } } : null },
    }),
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

jest.mock('@kv/media/native', () => ({
  ...jest.requireActual('@kv/media/native'),
  discardPhotoFiles: jest.fn(),
}));
const discarded = () => jest.mocked(discardPhotoFiles).mock.calls.flatMap(([uris]) => uris);

function Root() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <PortalHost />
    </>
  );
}
const stub = (name: string) =>
  function Stub() {
    return <Text>{name} stand-in</Text>;
  };

async function open(url: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  await renderRouter(
    {
      _layout: Root,
      'feedback/index': stub('choose'),
      'feedback/history': require('../app/feedback/history').default,
      'feedback/write': require('../app/feedback/write').default,
      'feedback/review': require('../app/feedback/review').default,
      'feedback/sent': require('../app/feedback/sent').default,
      '(app)/settings': stub('settings'),
    },
    { initialUrl: url },
  );
  /* eslint-enable @typescript-eslint/no-require-imports */
}

const store = () => createFeedbackStore(mockStorage);

async function saveWaiting(
  text: string,
  screenshots: WaitingItem['screenshots'] = [],
): Promise<WaitingItem> {
  const item = newFeedback(
    { kind: 'problem', text, area: 'messages', screenshots },
    () => `id-${++mockIds}`,
  );
  await store().save(feedbackOwner('a1'), item, 'offline');
  return item;
}

beforeEach(() => {
  mockAccount = 'a1';
  mockData.clear();
  mockInvoke.mockClear();
  jest.mocked(discardPhotoFiles).mockClear();
  dropHeldFeedback();
});

test('the history and Send now send nothing; only "Send to the team" does', async () => {
  await saveWaiting('The Messages tab stays blank');
  await open('/settings');
  await act(() => router.push('/feedback/history'));
  expect(await screen.findByText('The Messages tab stays blank')).toBeTruthy();
  expect(screen.getByText(/while offline\. Not sent yet\.$/)).toBeTruthy();
  expectAccessible(screen.toJSON() as never);
  await act(async () => undefined);
  expect(mockInvoke).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Send now' }));
  const send = await screen.findByRole('button', { name: 'Send to the team' });
  expect(screen.getByText('The Messages tab stays blank')).toBeTruthy();
  await act(async () => undefined);
  expect(mockInvoke).not.toHaveBeenCalled();

  await fireEvent.press(send);
  expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  // Sent sits on Settings alone, and "See your feedback" opens the history.
  await fireEvent.press(screen.getByRole('button', { name: 'See your feedback' }));
  expect(await screen.findByText(/Reference 7KQ-4M2$/)).toBeTruthy();
  expect(screen.queryByText('The Messages tab stays blank')).toBeNull();
  expect(screen.queryByText('Waiting to send')).toBeNull();
  await act(() => router.back());
  expect(await screen.findByText('settings stand-in')).toBeTruthy();
});

test('Edit opens the form with the saved text, as the same item', async () => {
  const item = await saveWaiting('Photos load slowly');
  await open('/feedback/history');
  await fireEvent.press(await screen.findByRole('button', { name: 'Edit' }));
  expect(await screen.findByDisplayValue('Photos load slowly')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Photos load very slowly');
  await fireEvent.press(screen.getByRole('button', { name: 'Check before sending' }));
  await screen.findByRole('button', { name: 'Send to the team' });
  await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
  await screen.findByRole('header', { name: 'Thanks. The team has it.' });
  expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({
    idempotency_key: item.key,
    text: 'Photos load very slowly',
  });
});

test('Delete asks first, then removes the item and its screenshot files from the phone', async () => {
  await saveWaiting('Photos load slowly', [
    { uri: 'file:///cache/ImagePicker/a.jpg' },
    { uri: 'file:///cache/ImageManipulator/b.jpg', mediaId: 'm1' },
  ]);
  await open('/feedback/history');
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('header', { name: 'Delete this feedback?' })).toBeTruthy();
  expect(mockData.get(feedbackItemsKey('a1'))).toContain('Photos load slowly');
  expect(discardPhotoFiles).not.toHaveBeenCalled();
  const buttons = screen.getAllByRole('button', { name: 'Delete' });
  await fireEvent.press(buttons[buttons.length - 1]!);
  expect(await screen.findByRole('header', { name: 'Nothing here yet' })).toBeTruthy();
  await waitFor(() => expect(mockData.get(feedbackItemsKey('a1'))).not.toContain('Photos'));
  await waitFor(() =>
    expect(discarded()).toEqual([
      'file:///cache/ImagePicker/a.jpg',
      'file:///cache/ImageManipulator/b.jpg',
    ]),
  );
  expect(mockInvoke).not.toHaveBeenCalled();
});

test("a sent item's screenshot files are deleted once the team has it", async () => {
  await saveWaiting('Photos load slowly', [
    { uri: 'file:///cache/ImagePicker/a.jpg', mediaId: 'm1' },
  ]);
  await open('/feedback/history');
  await fireEvent.press(await screen.findByRole('button', { name: 'Send now' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
  expect(await screen.findByRole('header', { name: 'Thanks. The team has it.' })).toBeTruthy();
  expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['m1'] });
  expect(discarded()).toEqual(['file:///cache/ImagePicker/a.jpg']);
});

test('a send that did not go through keeps the screenshot files', async () => {
  mockInvoke.mockResolvedValueOnce({ ok: false, code: 'network' });
  await saveWaiting('Photos load slowly', [
    { uri: 'file:///cache/ImagePicker/a.jpg', mediaId: 'm1' },
  ]);
  await open('/feedback/history');
  await fireEvent.press(await screen.findByRole('button', { name: 'Send now' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send to the team' }));
  await act(async () => undefined);
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
  expect(discardPhotoFiles).not.toHaveBeenCalled();
});

test("another account's list is not shown", async () => {
  await saveWaiting('Photos load slowly');
  mockAccount = 'a2';
  await open('/feedback/history');
  expect(await screen.findByRole('header', { name: 'Nothing here yet' })).toBeTruthy();
  expect(screen.queryByText('Photos load slowly')).toBeNull();
});

test('a visitor has no history: the route goes back to Choose', async () => {
  mockAccount = null;
  await open('/feedback/history');
  expect(await screen.findByText('choose stand-in')).toBeTruthy();
});

test('"Send new feedback" opens Choose', async () => {
  await open('/feedback/history');
  await fireEvent.press(await screen.findByRole('button', { name: 'Send new feedback' }));
  expect(await screen.findByText('choose stand-in')).toBeTruthy();
});
