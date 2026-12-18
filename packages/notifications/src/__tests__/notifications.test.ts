import { err, ok, type Client } from '@kv/kernel';

import { getPreferences, NOTIFICATION_TYPES, setPreference } from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('preferences', () => {
  test('gives one switch per known type, in the fixed order, leaving out unknown types', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { type: 'reply', on: false },
        { type: 'event_reminder', on: true },
        { type: 'new_message', on: true },
        { type: 'new_follower', on: true },
        { type: 'join_request', on: false },
      ]),
    );
    expect(await getPreferences(client)).toEqual(
      ok([
        { type: 'new_message', on: true },
        { type: 'reply', on: false },
        { type: 'new_follower', on: true },
        { type: 'join_request', on: false },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('get_preferences', {});
    expect(NOTIFICATION_TYPES).toEqual(['new_message', 'reply', 'new_follower', 'join_request']);
  });

  test('a type the server left out is not shown', async () => {
    const { client } = fakeClient(ok([{ type: 'reply', on: true }]));
    expect(await getPreferences(client)).toEqual(ok([{ type: 'reply', on: true }]));
  });

  test('passes refusals through', async () => {
    expect(await getPreferences(fakeClient(err('network')).client)).toEqual(err('network'));
    expect(await setPreference(fakeClient(err('invalid')).client, 'reply', true)).toEqual(
      err('invalid'),
    );
  });

  test('saves one type at once', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    expect(await setPreference(client, 'new_follower', false)).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('set_preference', { type: 'new_follower', on: false });
  });
});
