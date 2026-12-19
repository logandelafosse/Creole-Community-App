import { err, ok, type Client, type Result } from '@kv/kernel';

import { cancelDeletion, getGate, requestDeletion } from '../index';

function fakeClient(result: Result<unknown>) {
  const rpc = jest.fn(async () => result);
  const client = { rpc, view: jest.fn(), auth: {} } as unknown as Client;
  return { client, rpc };
}

describe('account deletion client', () => {
  it('requests deletion and returns the purge time', async () => {
    const { client, rpc } = fakeClient(ok('2027-01-01T12:00:00+00:00'));
    await expect(requestDeletion(client)).resolves.toEqual(ok('2027-01-01T12:00:00+00:00'));
    expect(rpc).toHaveBeenCalledWith('request_deletion', {});
  });

  it('passes a refused request through', async () => {
    const { client } = fakeClient(err('invalid_transition'));
    await expect(requestDeletion(client)).resolves.toEqual(err('invalid_transition'));
  });

  it('cancels and returns the state the account is back in', async () => {
    const { client, rpc } = fakeClient(ok('suspended'));
    await expect(cancelDeletion(client)).resolves.toEqual(ok('suspended'));
    expect(rpc).toHaveBeenCalledWith('cancel_deletion', {});
  });

  it('treats an unknown state from a cancel as unknown', async () => {
    const { client } = fakeClient(ok('gone'));
    await expect(cancelDeletion(client)).resolves.toEqual(err('unknown'));
  });

  it('reads the purge time from the gate while a deletion is pending', async () => {
    const { client } = fakeClient(
      ok([
        {
          state: 'deletion_pending',
          rules_version_due: null,
          ui_language: 'en',
          purge_at: '2027-01-01T12:00:00+00:00',
        },
      ]),
    );
    await expect(getGate(client)).resolves.toEqual(
      ok({
        state: 'deletion_pending',
        rulesVersionDue: null,
        uiLanguage: 'en',
        purgeAt: '2027-01-01T12:00:00+00:00',
      }),
    );
  });
});
