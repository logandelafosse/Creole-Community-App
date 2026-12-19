import type { Client } from '@kv/kernel';
import { ok } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { SignIn } from '@/gate/SignIn';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

type AuthError = { code?: string; status?: number } | null;

function fakeClient(verifyError: AuthError = null) {
  const auth = {
    signInWithOtp: jest.fn(async () => ({ data: {}, error: null as AuthError })),
    verifyOtp: jest.fn(async () => ({ data: {}, error: verifyError })),
  };
  const rpc = jest.fn(async () => ok([{ id: 'google' }, { id: 'email' }]));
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
