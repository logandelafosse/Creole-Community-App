import { isRunningInExpoGo } from 'expo';

import { expoGoLink, hasNativeModule, inExpoGo } from '../native';

jest.mock('expo-linking', () => ({
  createURL: (path: string) => `exp://192.168.1.5:8081/--/${path}`,
}));

const { Platform } = jest.requireActual<typeof import('react-native')>('react-native');
const goApp = jest.mocked(isRunningInExpoGo);
const os = Platform.OS;
const setOs = (value: typeof Platform.OS) =>
  Object.defineProperty(Platform, 'OS', { value, configurable: true });

afterEach(() => {
  setOs(os);
  goApp.mockReturnValue(false);
});

describe('inExpoGo', () => {
  test('is true in the Expo Go app on a phone', () => {
    goApp.mockReturnValue(true);
    setOs('ios');
    expect(inExpoGo()).toBe(true);
    setOs('android');
    expect(inExpoGo()).toBe(true);
  });

  test('is false in a development or store build', () => {
    goApp.mockReturnValue(false);
    expect(inExpoGo()).toBe(false);
  });

  test('is false on web, whatever expo says', () => {
    goApp.mockReturnValue(true);
    setOs('web');
    expect(inExpoGo()).toBe(false);
  });
});

describe('hasNativeModule', () => {
  test('is true for a module in this build and false for one that is not', () => {
    // jest-expo's preset stands in for a build with every Expo module.
    expect(hasNativeModule('ExpoAgeRange')).toBe(true);
    expect(hasNativeModule('NotInThisBuild')).toBe(false);
  });
});

describe('expoGoLink', () => {
  test("is the dev server's exp:// address for a path", () => {
    expect(expoGoLink('auth/callback')).toBe('exp://192.168.1.5:8081/--/auth/callback');
  });
});
