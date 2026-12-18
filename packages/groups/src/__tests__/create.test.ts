import { err, ok, type Client } from '@kv/kernel';
import { t } from '@kv/localization';

import {
  canCreateGroup,
  createGroup,
  createRefusal,
  GROUP_LIMITS,
  validateGroup,
  type CreateRefusal,
} from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('canCreateGroup', () => {
  it('says yes', async () => {
    const { client, rpc } = fakeClient(
      ok([{ allowed: true, reason: null, active_days: 3, required_days: 30 }]),
    );
    expect(await canCreateGroup(client)).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('can_create_group', {});
  });

  it('gives the reason, my days and the days needed', async () => {
    const { client } = fakeClient(
      ok([{ allowed: false, reason: 'too_few_active_days', active_days: 29, required_days: 30 }]),
    );
    expect(await canCreateGroup(client)).toEqual(
      ok({ reason: 'too_few_active_days', activeDays: 29, requiredDays: 30 }),
    );
  });

  it('passes a refusal on, and treats an empty answer as unknown', async () => {
    expect(await canCreateGroup(fakeClient(err('not_active')).client)).toEqual(err('not_active'));
    expect(await canCreateGroup(fakeClient(ok([])).client)).toEqual(err('unknown'));
  });
});

describe('createRefusal', () => {
  const text = (r: CreateRefusal) => {
    const ref = createRefusal(r);
    return t(ref.k, ref.params);
  };

  it('says each reason in plain words', () => {
    expect(text({ reason: 'too_few_active_days', activeDays: 29, requiredDays: 30 })).toBe(
      'You can start a group once you have used the app on at least 30 days. Days so far: 29.',
    );
    expect(text({ reason: 'sanctioned', activeDays: 40, requiredDays: 30 })).toBe(
      "Because of a recent moderation step on your account, you can't start a group for now. You can still join groups.",
    );
    expect(text({ reason: 'something_new', activeDays: 0, requiredDays: 30 })).toBe(
      "You can't start a group right now.",
    );
  });
});

describe('validateGroup', () => {
  it('needs a name and keeps to the limits the server checks', () => {
    expect(validateGroup({ name: '  ', description: '' })).toEqual({ name: 'empty' });
    expect(
      validateGroup({
        name: 'a'.repeat(GROUP_LIMITS.name + 1),
        description: 'b'.repeat(GROUP_LIMITS.description + 1),
      }),
    ).toEqual({ name: 'too_long', description: 'too_long' });
    expect(validateGroup({ name: ` ${'é'.repeat(GROUP_LIMITS.name)} `, description: '' })).toEqual(
      {},
    );
  });
});

describe('createGroup', () => {
  it('sends the fields, trimmed, and returns the new id', async () => {
    const { client, rpc } = fakeClient(ok('g1'));
    const res = await createGroup(client, {
      name: '  Fiddle Circle ',
      description: ' Tunes. ',
      photoId: 'm1',
      visibility: 'private',
      joinPolicy: 'approval',
    });
    expect(res).toEqual(ok('g1'));
    expect(rpc).toHaveBeenCalledWith('create_group', {
      name: 'Fiddle Circle',
      description: 'Tunes.',
      photo: 'm1',
      visibility: 'private',
      join_policy: 'approval',
    });
  });

  it('leaves out an empty description and no photo', async () => {
    const { client, rpc } = fakeClient(ok('g2'));
    await createGroup(client, {
      name: 'Porch',
      description: '  ',
      photoId: null,
      visibility: 'public',
      joinPolicy: 'open',
    });
    expect(rpc).toHaveBeenCalledWith('create_group', {
      name: 'Porch',
      visibility: 'public',
      join_policy: 'open',
    });
  });

  it('passes a refusal on', async () => {
    const { client } = fakeClient(err('too_few_active_days'));
    expect(
      await createGroup(client, { name: 'X', visibility: 'public', joinPolicy: 'open' }),
    ).toEqual(err('too_few_active_days'));
  });
});
