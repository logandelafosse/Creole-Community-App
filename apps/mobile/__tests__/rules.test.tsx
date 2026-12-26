import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { setUiLanguage } from '@kv/localization';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Rules } from '@/gate/Rules';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

function clientReturning(...values: unknown[]) {
  const rpc = jest.fn();
  for (const v of values) rpc.mockResolvedValueOnce(v);
  return { client: { rpc, view: jest.fn() } as unknown as Client, rpc };
}

const v1 = { version: 1, body: 'Rules body one', body_lang: 'en', accepted: false };
const v2 = { version: 2, body: 'Rules body two', body_lang: 'en', accepted: false };

afterEach(() => setUiLanguage('en'));

describe('rules screen', () => {
  test('shows the rules and accepting moves on', async () => {
    const { client, rpc } = clientReturning(ok([v1]), ok('active'));
    const onDone = jest.fn();
    await render(<Rules client={client} onDone={onDone} />);
    expect(await screen.findByText('Rules body one')).toBeTruthy();
    expect(screen.getByText(/Everyone here agrees to them/)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('get_rules', { lang: 'en' });
    await fireEvent.press(screen.getByLabelText('I agree'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('active'));
    expect(rpc).toHaveBeenLastCalledWith('accept_rules', { version: 1 });
  });

  test('a member asked again is told the rules changed', async () => {
    const { client } = clientReturning(ok([v2]));
    await render(<Rules client={client} again onDone={jest.fn()} />);
    expect(await screen.findByText(/The rules have changed since you last agreed/)).toBeTruthy();
    expectAccessible(screen.toJSON() as never);
  });

  test('a newer version published meanwhile is read again before accepting', async () => {
    const { client, rpc } = clientReturning(
      ok([v1]),
      err('rules_outdated'),
      ok([v2]),
      ok('active'),
    );
    const onDone = jest.fn();
    await render(<Rules client={client} onDone={onDone} />);
    await screen.findByText('Rules body one');
    await fireEvent.press(screen.getByLabelText('I agree'));
    expect(
      await screen.findByText('The rules were just updated. Please read the new version.'),
    ).toBeTruthy();
    expect(await screen.findByText('Rules body two')).toBeTruthy();
    // The new text is here: no longer an error, but the reason to read it stays, above it.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByText('The rules were just updated. Please read the new version.'),
    ).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('I agree'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('active'));
    expect(rpc).toHaveBeenLastCalledWith('accept_rules', { version: 2 });
  });

  test('while signing up, a failed read offers Try again', async () => {
    const { client } = clientReturning(err('network'), ok([v1]));
    await render(<Rules client={client} onDone={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Rules body one')).toBeTruthy();
    expect(screen.queryByText(/You seem to be offline/)).toBeNull();
    expect(screen.getByRole('button', { name: 'I agree' })).toBeTruthy();
  });

  test('an answer that failed to send says why, and the text stays', async () => {
    const { client } = clientReturning(ok([v1]), err('network'), ok('active'));
    const onDone = jest.fn();
    await render(<Rules client={client} onDone={onDone} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'I agree' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.getByText('Rules body one')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'I agree' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('active'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('says so when the rules come back in English for another UI language', async () => {
    setUiLanguage('fr');
    const { client, rpc } = clientReturning(ok([v1]));
    await render(<Rules client={client} onDone={jest.fn()} />);
    await screen.findByText('Rules body one');
    expect(rpc).toHaveBeenCalledWith('get_rules', { lang: 'fr' });
    expect(screen.getByText(/shown in English because they are not yet available/)).toBeTruthy();
  });

  test('read only: shows that the rules are loading', async () => {
    const { client } = clientReturning(new Promise(() => {}));
    await render(<Rules client={client} />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
  });

  test('read only: a failed read shows an error with Try again, which reads again', async () => {
    const { client, rpc } = clientReturning(err('network'), ok([v1]));
    await render(<Rules client={client} />);
    expect(
      await screen.findByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Rules body one')).toBeTruthy();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'I agree' })).toBeNull();
  });

  test('no note when the rules are in the UI language', async () => {
    const { client } = clientReturning(ok([v1]));
    await render(<Rules client={client} onDone={jest.fn()} />);
    await screen.findByText('Rules body one');
    expect(screen.queryByText(/shown in English because/)).toBeNull();
  });
});
