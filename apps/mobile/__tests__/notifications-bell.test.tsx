import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router, Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { SECTIONS } from '@/navigation/tabs';

const NEW = { notification_id: 'n1', seen_at: null };
const SEEN = { notification_id: 'n1', seen_at: '2026-12-18T11:55:00Z' };

// What the next reads of the list answer; the last one repeats.
let mockAnswers: Promise<unknown>[] = [];
const mockRpc = jest.fn(async (name: string) => {
  if (name !== 'list_notifications') return err('not_found');
  return mockAnswers.length > 1 ? mockAnswers.shift() : mockAnswers[0];
});
const mockClient = { rpc: mockRpc } as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));
// The Messages badge has its own tests.
jest.mock('@kv/messaging', () => ({ useUnreadTotal: () => 0 }));

const asked = () => mockRpc.mock.calls.filter(([name]) => name === 'list_notifications').length;

async function open() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TabsLayout = require('../app/(app)/(tabs)/_layout').default;
  await renderRouter(
    {
      _layout: () => <Slot />,
      '(app)/(tabs)/_layout': TabsLayout,
      ...Object.fromEntries(
        SECTIONS.map((s) => [`(app)/(tabs)/${s}`, () => <Text>{s} screen</Text>]),
      ),
      '(app)/notifications': () => <Text>the list</Text>,
    },
    { initialUrl: '/home' },
  );
}

beforeEach(() => {
  mockRpc.mockClear();
  mockAnswers = [Promise.resolve(ok([]))];
});

test('the bell opens the list, and has no dot when nothing is new', async () => {
  await open();
  await waitFor(() => expect(asked()).toBe(1));
  expect(screen.queryByTestId('notifications-dot')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Notifications' }));
  expect(screen).toHavePathname('/notifications');
});

test('something unseen shows a dot and says so', async () => {
  mockAnswers = [Promise.resolve(ok([SEEN, NEW]))];
  await open();
  expect(await screen.findByRole('button', { name: 'Notifications, New' })).toBeTruthy();
  expect(screen.getByTestId('notifications-dot')).toBeTruthy();
});

test('another tab asks again; a failed read keeps the dot', async () => {
  mockAnswers = [Promise.resolve(ok([NEW])), Promise.resolve(err('network'))];
  await open();
  await screen.findByTestId('notifications-dot');
  await fireEvent.press(screen.getByTestId('tab-news'));
  await waitFor(() => expect(asked()).toBe(2));
  expect(screen.getByTestId('notifications-dot')).toBeTruthy();
});

test('coming back to the app asks again', async () => {
  const listeners: ((s: AppStateStatus) => void)[] = [];
  const listen = jest.spyOn(AppState, 'addEventListener');
  const usual = listen.getMockImplementation();
  listen.mockImplementation((_, listener) => {
    listeners.push(listener);
    return { remove: () => void listeners.splice(listeners.indexOf(listener), 1) } as never;
  });
  mockAnswers = [Promise.resolve(ok([])), Promise.resolve(ok([NEW]))];
  await open();
  await waitFor(() => expect(asked()).toBe(1));
  await act(async () => listeners.forEach((l) => l('active')));
  expect(await screen.findByTestId('notifications-dot')).toBeTruthy();
  // React Native's Jest setup mocks this already, so a restore would leave it answering nothing.
  listen.mockImplementation(usual!);
});

test('a read that answers once the list is open does not bring the dot back', async () => {
  let late: (v: unknown) => void = () => undefined;
  mockAnswers = [new Promise((r) => (late = r)), Promise.resolve(err('network'))];
  await open();
  await waitFor(() => expect(asked()).toBe(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Notifications' }));
  await act(async () => late(ok([NEW])));
  await act(async () => router.replace('/home'));
  await waitFor(() => expect(asked()).toBe(2));
  expect(screen.queryByTestId('notifications-dot')).toBeNull();
});

test('an earlier read that answers last is dropped', async () => {
  let late: (v: unknown) => void = () => undefined;
  mockAnswers = [new Promise((r) => (late = r)), Promise.resolve(ok([]))];
  await open();
  await fireEvent.press(screen.getByTestId('tab-news'));
  await waitFor(() => expect(asked()).toBe(2));
  await act(async () => late(ok([NEW])));
  expect(screen.queryByTestId('notifications-dot')).toBeNull();
});
