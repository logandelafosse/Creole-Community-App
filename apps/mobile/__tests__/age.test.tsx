import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import type { StoreAgeSignal } from '@kv/identity';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Age } from '@/gate/Age';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

function fakeClient(result: ReturnType<typeof ok<string>> | ReturnType<typeof err>) {
  const rpc = jest.fn(async () => result);
  const auth = { signOut: jest.fn(async () => ({ error: null })) };
  return { client: { rpc, view: jest.fn(), auth } as unknown as Client, rpc, auth };
}

async function fill(month: string, year: string) {
  await fireEvent.changeText(screen.getByLabelText('Month (1 to 12)'), month);
  await fireEvent.changeText(screen.getByLabelText('Year'), year);
  await fireEvent.press(screen.getByLabelText('Continue'));
}

describe('age screen', () => {
  test('asks a neutral question with no age in it', async () => {
    const { client } = fakeClient(ok('pending_invite'));
    await render(
      <Age
        client={client}
        readSignal={async () => 'unknown'}
        onDone={jest.fn()}
        onIneligible={jest.fn()}
      />,
    );
    expect(screen.getByText('When were you born?')).toBeTruthy();
    expect(screen.queryByText(/18/)).toBeNull();
    expectAccessible(screen.toJSON() as never);
  });

  test('an adult result moves on with the store signal sent', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    const onDone = jest.fn();
    const readSignal = jest.fn(async (): Promise<StoreAgeSignal> => 'adult');
    await render(
      <Age client={client} readSignal={readSignal} onDone={onDone} onIneligible={jest.fn()} />,
    );
    await fill('6', '1990');
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('pending_invite'));
    expect(rpc).toHaveBeenCalledWith('submit_age_check', {
      birth_year: 1990,
      birth_month: 6,
      store_signal: 'adult',
    });
  });

  test('an ineligible result signs out and closes', async () => {
    const { client, auth } = fakeClient(ok('age_ineligible'));
    const onDone = jest.fn();
    const onIneligible = jest.fn();
    await render(
      <Age
        client={client}
        readSignal={async () => 'minor'}
        onDone={onDone}
        onIneligible={onIneligible}
      />,
    );
    await fill('6', '1990');
    await waitFor(() => expect(onIneligible).toHaveBeenCalledTimes(1));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(onDone).not.toHaveBeenCalled();
  });

  test('a bad date is caught before anything is sent', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    const readSignal = jest.fn(async (): Promise<StoreAgeSignal> => 'unknown');
    await render(
      <Age client={client} readSignal={readSignal} onDone={jest.fn()} onIneligible={jest.fn()} />,
    );
    await fill('13', '1990');
    expect(
      await screen.findByText(
        'Enter your birth month as a number from 1 to 12 and your birth year as four digits.',
      ),
    ).toBeTruthy();
    expect(readSignal).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  test('a server refusal shows its message', async () => {
    const { client } = fakeClient(err('invalid_transition'));
    await render(
      <Age
        client={client}
        readSignal={async () => 'unknown'}
        onDone={jest.fn()}
        onIneligible={jest.fn()}
      />,
    );
    await fill('6', '1990');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText("That step isn't available right now.")).toBeTruthy();
  });
});
