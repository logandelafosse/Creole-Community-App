import { Platform } from 'react-native';

import { redirectUrl } from '@/session';

// Google and Apple sign-in on web come back to the page the app is served
// from (K104): the site's origin plus the base path, when there is one.
const mockConfig: { scheme: string; experiments: { baseUrl?: string } } = {
  scheme: 'creolecommunity-dev',
  experiments: {},
};
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockConfig;
    },
  },
}));

const os = Platform.OS;
const setOs = (value: typeof Platform.OS) =>
  Object.defineProperty(Platform, 'OS', { value, configurable: true });
const g = globalThis as { window?: unknown };
const win = g.window;

beforeEach(() => {
  g.window = { location: { origin: 'https://example.github.io' } };
  mockConfig.experiments = {};
});

afterEach(() => {
  setOs(os);
  g.window = win;
});

test('on web: the origin, then the base path', () => {
  setOs('web');
  expect(redirectUrl()).toBe('https://example.github.io');
  mockConfig.experiments = { baseUrl: '/Creole-Community-App' };
  expect(redirectUrl()).toBe('https://example.github.io/Creole-Community-App/');
});

test("on a phone: the app's own scheme", () => {
  setOs('ios');
  mockConfig.experiments = { baseUrl: '/Creole-Community-App' };
  expect(redirectUrl()).toBe('creolecommunity-dev://auth/callback');
});
