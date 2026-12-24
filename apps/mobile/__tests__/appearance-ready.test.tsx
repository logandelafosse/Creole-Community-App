// Opening the app with Dark chosen on a light phone. NativeWind has loaded by
// then and still says light until the phone confirms the change, so no screen
// may show before that.
import { act, render, screen } from '@testing-library/react-native';
import { hide as hideSplash, preventAutoHideAsync } from 'expo-splash-screen';
import { Appearance, Text } from 'react-native';

import RootLayout from '../app/_layout';
import { setAppearance } from '@/appearance';

let mockScheme: 'light' | 'dark' = 'light';
const mockListeners = new Set<() => void>();
jest.mock('nativewind', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  return {
    ...jest.requireActual('nativewind'),
    useColorScheme: () => ({
      colorScheme: useSyncExternalStore(
        (l: () => void) => {
          mockListeners.add(l);
          return () => mockListeners.delete(l);
        },
        () => mockScheme,
      ),
    }),
  };
});
// Dark was chosen before the app was last closed.
jest.mock('expo-secure-store', () => ({ getItem: () => 'dark', setItem: jest.fn() }));
jest.mock('react-native/Libraries/Utilities/Appearance', () => ({
  ...jest.requireActual('react-native/Libraries/Utilities/Appearance'),
  setColorScheme: jest.fn(),
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hide: jest.fn(),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: () => <MockScreen />,
}));
jest.mock('@/fonts', () => ({ useAppFonts: () => true }));
jest.mock('@/gate/appGate', () => ({ appGate: { start: jest.fn() } }));
const MockScreen = () => <Text>First screen</Text>;

/** The phone confirms the mode: NativeWind's scheme changes. */
const confirm = (scheme: 'light' | 'dark') =>
  act(async () => {
    mockScheme = scheme;
    mockListeners.forEach((l) => l());
  });

beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(hideSplash).mockClear();
  mockScheme = 'light';
});
afterEach(() => {
  jest.useRealTimers();
  setAppearance('system');
});

// First: it checks what loading the root layout did, before any test chose a mode.
test('the saved choice applies as the app opens, and the splash stays until it shows', async () => {
  expect(jest.mocked(Appearance.setColorScheme).mock.calls).toEqual([['dark']]);
  expect(preventAutoHideAsync).toHaveBeenCalledTimes(1);
  await render(<RootLayout />);
  expect(screen.queryByText('First screen')).toBeNull();
  expect(hideSplash).not.toHaveBeenCalled();
  await confirm('dark');
  expect(screen.getByText('First screen')).toBeTruthy();
  expect(hideSplash).toHaveBeenCalledTimes(1);
});

test('a phone that never confirms does not keep the app closed', async () => {
  setAppearance('dark');
  await render(<RootLayout />);
  await act(async () => jest.advanceTimersByTime(1000));
  expect(screen.getByText('First screen')).toBeTruthy();
});

test('nothing chosen waits for nothing, and a later choice blanks nothing', async () => {
  await render(<RootLayout />);
  expect(screen.getByText('First screen')).toBeTruthy();
  await act(async () => setAppearance('dark'));
  expect(screen.getByText('First screen')).toBeTruthy();
});
