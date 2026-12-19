import { expoGoLink } from '@kv/kernel/native';
import { isRunningInExpoGo } from 'expo';

import { redirectUrl } from '@/session';

jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  expoGoLink: jest.fn((path: string) => `exp://192.168.1.5:8081/--/${path}`),
}));

const goApp = jest.mocked(isRunningInExpoGo);

afterEach(() => goApp.mockReturnValue(false));

describe('sign-in return address', () => {
  test("a development or store build returns to the app's own scheme", () => {
    expect(redirectUrl()).toMatch(/^creolecommunity(-dev)?:\/\/auth\/callback$/);
    expect(expoGoLink).not.toHaveBeenCalled();
  });

  test("Expo Go returns to Expo Go's exp:// address for this dev server", () => {
    goApp.mockReturnValue(true);
    expect(redirectUrl()).toBe('exp://192.168.1.5:8081/--/auth/callback');
  });
});
