import type { Client } from '@kv/kernel';
import { renderHook, render } from '@testing-library/react-native';
import { router } from 'expo-router';

const calls: string[] = [];
const mockStore = new Map<string, string>();
let tapped: ((path: string) => void) | null = null;
let mockPath = '/home';
const mockShown: (string | null)[] = [];
jest.mock('@kv/notifications/native', () => ({
  registerDevice: jest.fn(async (_client: unknown, _project: unknown, ask?: unknown) => {
    calls.push(ask ? 'register+ask' : 'register');
    return { ok: true, value: 'registered' };
  }),
  unregisterDevice: jest.fn(async () => {
    calls.push('unregister');
    return { ok: true, value: null };
  }),
  setShownPath: (path: string | null) => mockShown.push(path),
  usePushTaps: (open: (path: string) => void) => {
    tapped = open;
  },
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  usePathname: () => mockPath,
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
}));

/* eslint-disable import/first -- loads after the mocks above */
import { PushSetup, pushPrompt, useAskForPush } from '@/push';
import { signOutOfApp } from '@/signOut';
/* eslint-enable import/first */

beforeEach(() => {
  calls.length = 0;
  mockStore.clear();
  tapped = null;
});

describe('PushSetup', () => {
  it('on launch refreshes the token once the member is past the gate, without asking', async () => {
    const view = await render(<PushSetup member={false} />);
    expect(calls).toEqual([]);
    await view.rerender(<PushSetup member />);
    expect(calls).toEqual(['register']);
  });

  it('says which screen shows, and none once it is gone', async () => {
    const view = await render(<PushSetup member />);
    expect(mockShown.at(-1)).toBe('/home');
    mockPath = '/conversation/c1';
    await view.rerender(<PushSetup member />);
    expect(mockShown.at(-1)).toBe('/conversation/c1');
    await view.unmount();
    expect(mockShown.at(-1)).toBeNull();
  });

  it('opens the screen a tapped push names', async () => {
    await render(<PushSetup member />);
    tapped?.('/post/abc');
    expect(router.push).toHaveBeenCalledWith('/post/abc');
  });
});

describe('asking for push', () => {
  it('Messages and Notifications may ask, with the memory of the prompt', async () => {
    await renderHook(() => useAskForPush());
    expect(calls).toEqual(['register+ask']);
  });

  it('remembers on this phone that the member was asked', async () => {
    expect(await pushPrompt.asked()).toBe(false);
    await pushPrompt.remember();
    expect(await pushPrompt.asked()).toBe(true);
  });
});

describe('signOutOfApp', () => {
  it('removes the push token before the session ends', async () => {
    const signOut = jest.fn(async () => {
      calls.push('signOut');
      return { error: null };
    });
    const client = { auth: { signOut } } as unknown as Client;
    expect(await signOutOfApp(client)).toEqual({ ok: true, value: null });
    expect(calls).toEqual(['unregister', 'signOut']);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('can end the sessions on every phone', async () => {
    const signOut = jest.fn(async () => ({ error: null }));
    const client = { auth: { signOut } } as unknown as Client;
    expect(await signOutOfApp(client, 'global')).toEqual({ ok: true, value: null });
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
  });
});
