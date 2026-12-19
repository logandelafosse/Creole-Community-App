import type { Client } from '@kv/kernel';
import { ok } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Approval } from '@/gate/Approval';
import { Invite } from '@/gate/Invite';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

function clientReturning(...values: unknown[]) {
  const rpc = jest.fn();
  for (const v of values) rpc.mockResolvedValueOnce(v);
  return { client: { rpc, view: jest.fn() } as unknown as Client, rpc };
}

async function redeem(code: string) {
  await fireEvent.changeText(screen.getByLabelText('Invite code'), code);
  await fireEvent.press(screen.getByLabelText('Continue'));
}

describe('invite screen', () => {
  test('a good code moves on', async () => {
    const { client } = clientReturning(ok([{ state: 'pending_rules', error: null }]));
    const onDone = jest.fn();
    await render(<Invite client={client} onDone={onDone} />);
    await redeem('abcde-fghjk');
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('pending_rules'));
  });

  test('a wrong code and a used-up code show different messages', async () => {
    const { client } = clientReturning(
      ok([{ state: null, error: 'invite_invalid' }]),
      ok([{ state: null, error: 'invite_used_up' }]),
    );
    const onDone = jest.fn();
    await render(<Invite client={client} onDone={onDone} />);
    await redeem('AAAAA-AAAAA');
    expect(
      await screen.findByText("That code doesn't match an invite. Check it and try again."),
    ).toBeTruthy();
    await redeem('BBBBB-BBBBB');
    expect(
      await screen.findByText(
        'That code has been used as many times as it allows. Ask for a new one.',
      ),
    ).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });
});

describe('approval screen', () => {
  test('checking while still waiting says so', async () => {
    const { client } = clientReturning(
      ok([{ state: 'pending_approval', rules_version_due: null }]),
    );
    const onMoved = jest.fn();
    await render(<Approval client={client} onMoved={onMoved} />);
    await fireEvent.press(screen.getByLabelText('Check again'));
    expect(await screen.findByText("It's not approved yet. Please check back later.")).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });

  test('once approved it moves on', async () => {
    const { client } = clientReturning(ok([{ state: 'pending_rules', rules_version_due: 1 }]));
    const onMoved = jest.fn();
    await render(<Approval client={client} onMoved={onMoved} />);
    await fireEvent.press(screen.getByLabelText('Check again'));
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith('pending_rules'));
  });
});
