import type { Client } from '@kv/kernel';
import { ok } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { SignIn } from '@/gate/SignIn';
import { sentCodeStore } from '@/gate/sentCode';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';

const mockValues = new Map<string, string>();
const mockStorage = {
  getItem: jest.fn(async (key: string) => mockValues.get(key) ?? null),
  setItem: jest.fn(async (key: string, value: string) => void mockValues.set(key, value)),
  removeItem: jest.fn(async (key: string) => void mockValues.delete(key)),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));
/** Everything this phone kept. */
const kept = () => [...mockValues.values()].join();

type AuthError = { code?: string; status?: number } | null;

function fakeClient(verifyError: AuthError = null, methods = ['google', 'email']) {
  const auth = {
    signInWithOtp: jest.fn(async () => ({ data: {}, error: null as AuthError })),
    verifyOtp: jest.fn(async () => ({ data: {}, error: verifyError })),
  };
  const rpc = jest.fn(async () => ok(methods.map((id) => ({ id }))));
  return { client: { rpc, view: jest.fn(), auth } as unknown as Client, auth };
}

async function openEmail(client: Client, onSignedIn = jest.fn()) {
  await render(<SignIn client={client} adapter={null} onSignedIn={onSignedIn} />);
  await fireEvent.press(await screen.findByLabelText('Continue with email'));
  return onSignedIn;
}

async function sendCode(address = 'Name@Example.com') {
  await fireEvent.changeText(screen.getByLabelText('Email address'), address);
  await fireEvent.press(screen.getByLabelText('Send code'));
  await screen.findByLabelText('Code');
}

describe('email code sign-in', () => {
  afterEach(() => {
    jest.useRealTimers();
    mockValues.clear();
  });

  test('a bad address shows a message and sends nothing', async () => {
    const { client, auth } = fakeClient();
    await openEmail(client);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'name@');
    await fireEvent.press(screen.getByLabelText('Send code'));
    expect(
      await screen.findByText('Enter a full email address, like name@example.com.'),
    ).toBeTruthy();
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });

  test('a correct code signs in', async () => {
    const { client, auth } = fakeClient();
    const onSignedIn = await openEmail(client);
    await sendCode();
    expect(screen.getByText('We sent a code to name@example.com. Enter it below.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Code'), '123456');
    await fireEvent.press(screen.getByLabelText('Continue'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      email: 'name@example.com',
      token: '123456',
      type: 'email',
    });
  });

  test('a wrong code says so and keeps the form', async () => {
    const { client } = fakeClient({ code: 'otp_expired', status: 403 });
    const onSignedIn = await openEmail(client);
    await sendCode();
    await fireEvent.changeText(screen.getByLabelText('Code'), '000000');
    await fireEvent.press(screen.getByLabelText('Continue'));
    expect(await screen.findByText("That code isn't right. Check it and try again.")).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  test('resend waits for the countdown, then sends again', async () => {
    jest.useFakeTimers();
    const { client, auth } = fakeClient();
    await openEmail(client);
    await sendCode();
    expect(screen.getByLabelText('Send a new code')).toBeDisabled();
    expect(screen.getByText('You can ask for a new code in 60 seconds.')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    expect(screen.queryByText(/You can ask for a new code/)).toBeNull();
    expect(screen.getByLabelText('Send a new code')).toBeEnabled();
    await fireEvent.press(screen.getByLabelText('Send a new code'));
    await waitFor(() => expect(auth.signInWithOtp).toHaveBeenCalledTimes(2));
  });

  test('another address goes back to the first step', async () => {
    const { client } = fakeClient();
    await openEmail(client);
    await sendCode();
    await fireEvent.press(screen.getByLabelText('Use a different email'));
    expect(await screen.findByLabelText('Email address')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Other ways to sign in'));
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
  });
});

describe('leaving the app to read the code', () => {
  const MINUTE = 60_000;
  const signIn = (client: Client, onSignedIn = jest.fn()) => (
    <SignIn client={client} adapter={null} onSignedIn={onSignedIn} />
  );

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2030-01-10T12:00:00Z') });
  });
  afterEach(async () => {
    await sentCodeStore(mockStorage).forget();
    jest.useRealTimers();
    mockValues.clear();
  });

  /** Sends a code, closes the app, and opens it again `after` milliseconds later. */
  async function reopen(after: number, client = fakeClient()) {
    await openEmail(client.client);
    await sendCode();
    await screen.unmount();
    jest.setSystemTime(Date.now() + after);
    const onSignedIn = jest.fn();
    await render(signIn(client.client, onSignedIn));
    return { ...client, onSignedIn };
  }

  test('opened again, the app is on the code step, and the code signs in', async () => {
    const { auth, onSignedIn } = await reopen(5 * MINUTE);
    expect(await screen.findByLabelText('Code')).toBeTruthy();
    expect(screen.getByText('We sent a code to name@example.com. Enter it below.')).toBeTruthy();
    expect(screen.getByLabelText('Send a new code')).toBeEnabled();
    await fireEvent.changeText(screen.getByLabelText('Code'), '123456');
    await fireEvent.press(screen.getByLabelText('Continue'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      email: 'name@example.com',
      token: '123456',
      type: 'email',
    });
    expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
  });

  test('opened again within the minute, the wait for a new code goes on', async () => {
    await reopen(20_000);
    expect(await screen.findByText('You can ask for a new code in 40 seconds.')).toBeTruthy();
    expect(screen.getByLabelText('Send a new code')).toBeDisabled();
  });

  test('a code that has run out is forgotten, and the sign-in buttons show', async () => {
    await reopen(60 * MINUTE);
    expect(await screen.findByLabelText('Continue with email')).toBeTruthy();
    expect(screen.queryByLabelText('Code')).toBeNull();
    await waitFor(() => expect(kept()).toBe(''));
  });

  test('a clock set back, or a value that is not ours, opens the first step', async () => {
    await reopen(-5 * MINUTE);
    expect(await screen.findByLabelText('Continue with email')).toBeTruthy();
    await screen.unmount();
    mockValues.set('kv.sign_in.sent_code', '{"email":1}');
    await render(signIn(fakeClient().client));
    expect(await screen.findByLabelText('Continue with email')).toBeTruthy();
  });

  test('a code step whose sign-in method has been turned off shows the methods that are left', async () => {
    mockValues.set(
      'kv.sign_in.sent_code',
      JSON.stringify({ email: 'name@example.com', sentAt: Date.now() }),
    );
    await render(signIn(fakeClient(null, ['google']).client));
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.queryByLabelText('Code')).toBeNull();
    expect(screen.queryByLabelText('Continue with email')).toBeNull();
  });

  test('storage that fails opens the first step', async () => {
    mockStorage.getItem.mockRejectedValueOnce(new Error('locked'));
    await render(signIn(fakeClient().client));
    expect(await screen.findByLabelText('Continue with email')).toBeTruthy();
  });

  test('only the address and the time are kept, never the code', async () => {
    const { client } = fakeClient({ code: 'otp_expired', status: 403 });
    await openEmail(client);
    await sendCode();
    await fireEvent.changeText(screen.getByLabelText('Code'), '987654');
    await fireEvent.press(screen.getByLabelText('Continue'));
    await screen.findByText("That code isn't right. Check it and try again.");
    expect(JSON.parse(kept())).toEqual({ email: 'name@example.com', sentAt: Date.now() });
  });

  test('a different address forgets the first one', async () => {
    const { client } = fakeClient();
    await openEmail(client);
    await sendCode();
    await fireEvent.press(screen.getByLabelText('Use a different email'));
    await waitFor(() => expect(kept()).toBe(''));
    await screen.unmount();
    await render(signIn(client));
    expect(await screen.findByLabelText('Continue with email')).toBeTruthy();
  });

  test('back from a different address to the methods, email starts empty again', async () => {
    await reopen(5 * MINUTE);
    await screen.findByLabelText('Code');
    await fireEvent.press(screen.getByLabelText('Use a different email'));
    await fireEvent.press(screen.getByLabelText('Other ways to sign in'));
    await fireEvent.press(await screen.findByLabelText('Continue with email'));
    expect(screen.getByLabelText('Email address')).toBeTruthy();
  });
});

describe('a code whose answer comes late', () => {
  afterEach(() => mockValues.clear());

  test('a code sent after the screen closed is still kept', async () => {
    const { client, auth } = fakeClient();
    const sent = deferred<{ data: object; error: AuthError }>();
    auth.signInWithOtp.mockReturnValueOnce(sent.promise);
    await openEmail(client);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'name@example.com');
    await fireEvent.press(screen.getByLabelText('Send code'));
    await screen.unmount();
    sent.resolve({ data: {}, error: null });
    await waitFor(() => expect(kept()).toContain('name@example.com'));
  });

  test('a code sent after someone signed in is not kept', async () => {
    const { client, auth } = fakeClient();
    const sent = deferred<{ data: object; error: AuthError }>();
    auth.signInWithOtp.mockReturnValueOnce(sent.promise);
    await openEmail(client);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'name@example.com');
    await fireEvent.press(screen.getByLabelText('Send code'));
    await sentCodeStore(mockStorage).forget();
    await act(async () => sent.resolve({ data: {}, error: null }));
    await screen.findByLabelText('Code');
    await sentCodeStore(mockStorage).load();
    expect(kept()).toBe('');
  });
});

describe("the keyboard's Enter, pressed twice", () => {
  afterEach(() => mockValues.clear());

  test('asks for one code', async () => {
    const { client, auth } = fakeClient();
    await openEmail(client);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'name@example.com');
    const box = screen.getByTestId('email-address');
    await act(async () => {
      box.props.onSubmitEditing();
      box.props.onSubmitEditing();
    });
    expect(await screen.findByLabelText('Code')).toBeTruthy();
    expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
  });

  test('checks the code once, and a failed try can be made again', async () => {
    const { client, auth } = fakeClient({ code: 'otp_expired', status: 403 });
    await openEmail(client);
    await sendCode();
    await fireEvent.changeText(screen.getByLabelText('Code'), '000000');
    const box = screen.getByTestId('email-code');
    await act(async () => {
      box.props.onSubmitEditing();
      box.props.onSubmitEditing();
    });
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText('Continue'));
    await waitFor(() => expect(auth.verifyOtp).toHaveBeenCalledTimes(2));
  });
});
