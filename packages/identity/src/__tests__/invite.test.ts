import { err, ok, type Client } from '@kv/kernel';

import { approveAccount, createInviteCodes, redeemInvite, setSignupMode } from '../index';

function clientReturning(value: unknown) {
  const rpc = jest.fn(async () => value);
  return { client: { rpc, view: jest.fn() } as unknown as Client, rpc };
}

describe('redeemInvite', () => {
  it('returns the next state for a good code', async () => {
    const { client, rpc } = clientReturning(ok([{ state: 'pending_rules', error: null }]));
    await expect(redeemInvite(client, '  ABCDE-FGHJK ')).resolves.toEqual(ok('pending_rules'));
    expect(rpc).toHaveBeenCalledWith('redeem_invite', { code: 'ABCDE-FGHJK' });
  });

  it.each(['invite_invalid', 'invite_used_up', 'invite_expired', 'rate_limited'])(
    'passes on the refusal %s',
    async (code) => {
      const { client } = clientReturning(ok([{ state: null, error: code }]));
      await expect(redeemInvite(client, 'ABCDE-FGHJK')).resolves.toEqual(err(code));
    },
  );

  it('calls an empty code invalid without asking the server', async () => {
    const { client, rpc } = clientReturning(ok([]));
    await expect(redeemInvite(client, '   ')).resolves.toEqual(err('invite_invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('admin calls', () => {
  it('sets the sign-up mode', async () => {
    const { client, rpc } = clientReturning(ok(null));
    await expect(setSignupMode(client, 'open')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('set_signup_mode', { mode: 'open' });
  });

  it('makes codes with only the options given', async () => {
    const { client, rpc } = clientReturning(ok(['AAAAA-BBBBB']));
    await expect(createInviteCodes(client, 1)).resolves.toEqual(ok(['AAAAA-BBBBB']));
    expect(rpc).toHaveBeenCalledWith('create_invite_codes', { count: 1 });
    const expiresAt = new Date('2027-01-31T00:00:00Z');
    await createInviteCodes(client, 5, { maxUses: 2, expiresAt });
    expect(rpc).toHaveBeenLastCalledWith('create_invite_codes', {
      count: 5,
      max_uses: 2,
      expires_at: '2027-01-31T00:00:00.000Z',
    });
  });

  it('approves an account', async () => {
    const { client, rpc } = clientReturning(ok('pending_rules'));
    await expect(approveAccount(client, 'acc', true)).resolves.toEqual(ok('pending_rules'));
    expect(rpc).toHaveBeenCalledWith('approve_account', { account: 'acc', approve: true });
  });

  it('passes on a refusal for someone who is not an admin', async () => {
    const { client } = clientReturning(err('forbidden'));
    await expect(approveAccount(client, 'acc', true)).resolves.toEqual(err('forbidden'));
  });
});
