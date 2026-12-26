import { ok, type Client } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';
import { isRunningInExpoGo } from 'expo';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import {
  registerDevice,
  setShownPath,
  unregisterDevice,
  usePushTaps,
  UNREGISTER_TIMEOUT_MS,
  type PromptMemory,
} from '../../native';

jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({ type: 'expo', data: 'ExponentPushToken[t1]' })),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponse: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
}));

const N = jest.mocked(Notifications);
const ID = '0b5c3a1e-1111-4222-8333-444455556666';
const PROJECT = 'eas-project';

function fakeClient() {
  const rpc = jest.fn(async (..._args: unknown[]) => ok(undefined));
  return { client: { rpc } as unknown as Client, rpc };
}

const perm = (granted: boolean, canAskAgain = true) =>
  ({
    granted,
    canAskAgain,
    status: granted ? 'granted' : 'undetermined',
    expires: 'never',
  }) as never;

/** A phone's memory of the prompt; `asked` says whether it was shown before. */
function memory(asked = false): PromptMemory & { remembered: number } {
  const m = {
    remembered: 0,
    asked: async () => asked || m.remembered > 0,
    remember: async () => {
      m.remembered++;
    },
  };
  return m;
}

function setOS(os: string) {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
}

beforeEach(async () => {
  jest.clearAllMocks();
  setOS('ios');
  // Forget a token an earlier test registered.
  await unregisterDevice(fakeClient().client);
  jest.clearAllMocks();
});

describe('a push that arrives while the app is open', () => {
  const CHAT = { type: 'new_message', subject_type: 'conversation', subject_id: ID };
  const REPLY = { type: 'reply', subject_type: 'post', subject_id: ID };
  /** What the handler says about a push with this data: whether it shows. */
  async function shows(data: unknown) {
    const { handleNotification } = N.setNotificationHandler.mock.calls.at(-1)![0]!;
    const said = await handleNotification({ request: { content: { data } } } as never);
    expect(said.shouldShowBanner).toBe(said.shouldShowList);
    return said.shouldShowBanner;
  }
  beforeEach(async () => {
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    await registerDevice(fakeClient().client, PROJECT);
  });
  afterEach(() => setShownPath(null));

  it('shows, whatever screen is open', async () => {
    expect(await shows(CHAT)).toBe(true);
    setShownPath('/messages');
    expect(await shows(CHAT)).toBe(true);
    setShownPath(`/post/${ID}`);
    expect(await shows(REPLY)).toBe(true);
    expect(await shows(undefined)).toBe(true);
  });

  it('but not for a message in the chat that is open', async () => {
    setShownPath(`/conversation/${ID}`);
    expect(await shows(CHAT)).toBe(false);
    expect(await shows({ ...CHAT, subject_id: ID.replace('0b5c', '1c6d') })).toBe(true);
    expect(await shows(REPLY)).toBe(true);
    // Another screen on top of the chat: the message can't be seen there.
    setShownPath(`/actor/${ID}`);
    expect(await shows(CHAT)).toBe(true);
  });
});

describe('registerDevice', () => {
  it('in Expo Go does nothing: no prompt, no token (Expo Go has no push on Android)', async () => {
    const { client, rpc } = fakeClient();
    jest.mocked(isRunningInExpoGo).mockReturnValue(true);
    try {
      for (const os of ['ios', 'android']) {
        setOS(os);
        expect(await registerDevice(client, PROJECT, memory())).toEqual(ok('unsupported'));
      }
      expect(N.getPermissionsAsync).not.toHaveBeenCalled();
      expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
      expect(N.getExpoPushTokenAsync).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      jest.mocked(isRunningInExpoGo).mockReturnValue(false);
    }
  });

  it('does nothing on web, without a client, or without an EAS project', async () => {
    const { client } = fakeClient();
    expect(await registerDevice(null, PROJECT)).toEqual(ok('unsupported'));
    expect(await registerDevice(client, undefined)).toEqual(ok('unsupported'));
    setOS('web');
    expect(await registerDevice(client, PROJECT)).toEqual(ok('unsupported'));
    expect(N.getPermissionsAsync).not.toHaveBeenCalled();
  });

  it('on launch stores the token only when push is already allowed, and never asks', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(false));
    expect(await registerDevice(client, PROJECT)).toEqual(ok('not_asked'));
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();

    N.getPermissionsAsync.mockResolvedValue(perm(true));
    expect(await registerDevice(client, PROJECT)).toEqual(ok('registered'));
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(N.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: PROJECT });
    expect(rpc).toHaveBeenCalledWith('register_push_token', {
      token: 'ExponentPushToken[t1]',
      platform: 'ios',
    });
  });

  it('asks in context once ever, then stores the token after a yes', async () => {
    const { client, rpc } = fakeClient();
    const ask = memory();
    N.getPermissionsAsync.mockResolvedValue(perm(false));
    N.requestPermissionsAsync.mockResolvedValue(perm(true));
    expect(await registerDevice(client, PROJECT, ask)).toEqual(ok('registered'));
    expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(ask.remembered).toBe(1);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('never asks again after a no, even where the system would let it', async () => {
    const { client, rpc } = fakeClient();
    const ask = memory();
    N.getPermissionsAsync.mockResolvedValue(perm(false));
    N.requestPermissionsAsync.mockResolvedValue(perm(false));
    expect(await registerDevice(client, PROJECT, ask)).toEqual(ok('denied'));
    expect(await registerDevice(client, PROJECT, ask)).toEqual(ok('denied'));
    expect(await registerDevice(client, PROJECT, memory(true))).toEqual(ok('denied'));
    expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not ask when the system says it may not, and stores nothing', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(false, false));
    expect(await registerDevice(client, PROJECT, memory())).toEqual(ok('denied'));
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('makes the Android channel before asking', async () => {
    setOS('android');
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    expect(await registerDevice(client, PROJECT)).toEqual(ok('registered'));
    expect(N.setNotificationChannelAsync).toHaveBeenCalledWith(
      'default',
      expect.objectContaining({ importance: 4 }),
    );
    expect(rpc.mock.calls[0]?.[1]).toEqual({ token: 'ExponentPushToken[t1]', platform: 'android' });
  });

  it('gives a code when the device cannot make a token', async () => {
    const { client } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    N.getExpoPushTokenAsync.mockRejectedValueOnce(new Error('simulator'));
    expect(await registerDevice(client, PROJECT)).toEqual({ ok: false, code: 'push_unavailable' });
  });
});

describe('unregisterDevice', () => {
  it('removes the token this device registered, once', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    await registerDevice(client, PROJECT);
    rpc.mockClear();
    expect(await unregisterDevice(client)).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('remove_push_token', { token: 'ExponentPushToken[t1]' });
    rpc.mockClear();
    expect(await unregisterDevice(client)).toEqual(ok(null));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does nothing when this device never registered and push is not allowed', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(false));
    expect(await unregisterDevice(client, PROJECT)).toEqual(ok(null));
    expect(N.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('in Expo Go never asks Expo for a token at sign-out', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    jest.mocked(isRunningInExpoGo).mockReturnValue(true);
    try {
      setOS('android');
      expect(await unregisterDevice(client, PROJECT)).toEqual(ok(null));
      expect(N.getExpoPushTokenAsync).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      jest.mocked(isRunningInExpoGo).mockReturnValue(false);
    }
  });

  it('asks Expo for the token when this run never registered but push is allowed', async () => {
    const { client, rpc } = fakeClient();
    N.getPermissionsAsync.mockResolvedValue(perm(true));
    expect(await unregisterDevice(client, PROJECT)).toEqual(ok(null));
    expect(N.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: PROJECT });
    expect(rpc).toHaveBeenCalledWith('remove_push_token', { token: 'ExponentPushToken[t1]' });
  });

  it('gives up after a time limit, so sign-out never hangs offline', async () => {
    jest.useFakeTimers();
    try {
      const rpc = jest.fn(() => new Promise(() => {}));
      const client = { rpc } as unknown as Client;
      N.getPermissionsAsync.mockResolvedValue(perm(true));
      const pending = unregisterDevice(client, PROJECT);
      await jest.advanceTimersByTimeAsync(UNREGISTER_TIMEOUT_MS);
      expect(await pending).toEqual({ ok: false, code: 'timeout' });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('usePushTaps', () => {
  const response = (data: unknown) =>
    ({ notification: { request: { content: { data } } } }) as never;

  it('opens the screen for the push that started the app, and for later taps', async () => {
    N.getLastNotificationResponse.mockReturnValueOnce(
      response({ type: 'reply', subject_type: 'post', subject_id: ID }),
    );
    const open = jest.fn();
    const { unmount } = await renderHook(() => usePushTaps(open));
    expect(open).toHaveBeenCalledWith(`/post/${ID}`);
    expect(N.clearLastNotificationResponse).toHaveBeenCalled();

    const listener = N.addNotificationResponseReceivedListener.mock.calls[0]?.[0];
    await act(async () =>
      listener?.(
        response({ type: 'new_follower', subject_type: 'actor', subject_id: 'me', actor_id: ID }),
      ),
    );
    expect(open).toHaveBeenLastCalledWith(`/actor/${ID}`);
    await act(async () => listener?.(response({ type: 'x' })));
    expect(open).toHaveBeenCalledTimes(2);
    await unmount();
  });
});
