import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import type { ProviderAdapter, ProviderResult } from '@kv/identity';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { SignIn } from '@/gate/SignIn';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

function fakeClient(methods = [{ id: 'google' }, { id: 'apple' }, { id: 'email' }]) {
  const auth = {
    signInWithIdToken: jest.fn(async () => ({ data: {}, error: null })),
    exchangeCodeForSession: jest.fn(async () => ({ data: {}, error: null })),
  };
  const rpc = jest.fn(async () => ok(methods));
  return { client: { rpc, view: jest.fn(), auth } as unknown as Client, rpc };
}

const adapterOf =
  (result: ProviderResult): ProviderAdapter =>
  async () =>
    result;

describe('sign-in screen', () => {
  test('shows one button per listed method this build supports', async () => {
    const { client } = fakeClient();
    await render(
      <SignIn client={client} adapter={adapterOf({ kind: 'cancelled' })} onSignedIn={jest.fn()} />,
    );
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.getByLabelText('Continue with Apple')).toBeTruthy();
    expect(screen.getByLabelText('Continue with email')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expectAccessible(screen.toJSON() as never);
  });

  test('a method turned off in the database has no button', async () => {
    const { client } = fakeClient([{ id: 'google' }]);
    await render(
      <SignIn client={client} adapter={adapterOf({ kind: 'cancelled' })} onSignedIn={jest.fn()} />,
    );
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.queryByLabelText('Continue with Apple')).toBeNull();
  });

  test('cancelling the provider sheet stays here with no error', async () => {
    const { client } = fakeClient();
    const onSignedIn = jest.fn();
    await render(
      <SignIn client={client} adapter={adapterOf({ kind: 'cancelled' })} onSignedIn={onSignedIn} />,
    );
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    await waitFor(() => expect(screen.getByLabelText('Continue with Google')).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  test('a session moves on', async () => {
    const { client } = fakeClient();
    const onSignedIn = jest.fn();
    await render(
      <SignIn
        client={client}
        adapter={adapterOf({ kind: 'code', code: 'c' })}
        onSignedIn={onSignedIn}
      />,
    );
    await fireEvent.press(await screen.findByLabelText('Continue with Apple'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
  });

  test('a failed sign-in says so', async () => {
    const { client } = fakeClient();
    await render(
      <SignIn client={client} adapter={adapterOf({ kind: 'failed' })} onSignedIn={jest.fn()} />,
    );
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Sign-in didn't work. Please try again.",
    );
  });

  test('a list that fails to load can be retried', async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValueOnce(err('network') as never);
    await render(
      <SignIn client={client} adapter={adapterOf({ kind: 'cancelled' })} onSignedIn={jest.fn()} />,
    );
    await fireEvent.press(await screen.findByLabelText('Try again'));
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
  });

  test('a build with no backend settings says sign-in is not set up', async () => {
    await render(<SignIn client={null} adapter={null} onSignedIn={jest.fn()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
