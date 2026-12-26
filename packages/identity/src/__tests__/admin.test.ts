import { err, ok, type Client } from '@kv/kernel';

import {
  cancelInviteCode,
  getInviteDefaultDays,
  getMyRoles,
  getSignupMode,
  INVITE_PAGE_SIZE,
  listInviteCodes,
  listInviteUses,
  listPendingAccounts,
  listStaff,
  parseInviteForm,
  setRole,
} from '../index';

function clientReturning(value: unknown) {
  const rpc = jest.fn(async () => value);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('getMyRoles', () => {
  it('keeps the known roles', async () => {
    const { client, rpc } = clientReturning(ok(['admin', 'owner', 'moderator']));
    await expect(getMyRoles(client)).resolves.toEqual(ok(['admin', 'moderator']));
    expect(rpc).toHaveBeenCalledWith('get_my_roles', {});
  });

  it('passes on an error', async () => {
    const { client } = clientReturning(err('network'));
    await expect(getMyRoles(client)).resolves.toEqual(err('network'));
  });
});

describe('getSignupMode', () => {
  it('returns a known mode', async () => {
    const { client, rpc } = clientReturning(ok('approval'));
    await expect(getSignupMode(client)).resolves.toEqual(ok('approval'));
    expect(rpc).toHaveBeenCalledWith('get_signup_mode', {});
  });

  it('calls anything else unknown', async () => {
    const { client } = clientReturning(ok('sometimes'));
    await expect(getSignupMode(client)).resolves.toEqual(err('unknown'));
  });

  it('passes on a refusal', async () => {
    const { client } = clientReturning(err('forbidden'));
    await expect(getSignupMode(client)).resolves.toEqual(err('forbidden'));
  });
});

describe('listInviteCodes', () => {
  const row = (id: number) => ({
    code_id: id,
    max_uses: 3,
    uses: 1,
    expires_at: id === 9 ? '2027-01-31T00:00:00Z' : null,
    created_at: '2026-12-01T00:00:00Z',
    cancelled_at: id === 8 ? '2026-12-02T00:00:00Z' : null,
  });

  it('shapes the rows and has no next page when the page is short', async () => {
    const { client, rpc } = clientReturning(ok([row(9), row(8)]));
    await expect(
      listInviteCodes(client, undefined, new Date('2026-12-18T00:00:00Z')),
    ).resolves.toEqual(
      ok({
        items: [
          {
            id: 9,
            maxUses: 3,
            uses: 1,
            expiresAt: '2027-01-31T00:00:00Z',
            expired: false,
            cancelledAt: null,
            createdAt: '2026-12-01T00:00:00Z',
          },
          {
            id: 8,
            maxUses: 3,
            uses: 1,
            expiresAt: null,
            expired: false,
            cancelledAt: '2026-12-02T00:00:00Z',
            createdAt: '2026-12-01T00:00:00Z',
          },
        ],
        next: null,
      }),
    );
    expect(rpc).toHaveBeenCalledWith('list_invite_codes', {});
  });

  it('marks a code whose expiry has passed', async () => {
    const { client } = clientReturning(ok([row(9)]));
    const res = await listInviteCodes(client, undefined, new Date('2027-02-01T00:00:00Z'));
    expect(res.ok && res.value.items[0]?.expired).toBe(true);
  });

  it('pages after the last code of a full page', async () => {
    const rows = Array.from({ length: INVITE_PAGE_SIZE }, (_, i) => row(200 - i));
    const { client, rpc } = clientReturning(ok(rows));
    const res = await listInviteCodes(client, 251);
    expect(res.ok && res.value.next).toBe(200 - INVITE_PAGE_SIZE + 1);
    expect(rpc).toHaveBeenCalledWith('list_invite_codes', { before_id: 251 });
  });
});

test.each([true, false])('cancelInviteCode passes on %s', async (cancelled) => {
  const { client, rpc } = clientReturning(ok(cancelled));
  await expect(cancelInviteCode(client, 7)).resolves.toEqual(ok(cancelled));
  expect(rpc).toHaveBeenCalledWith('cancel_invite_code', { code_id: 7 });
});

describe('listInviteUses', () => {
  const row = (access_state: string, name: string | null = null) => ({
    account_id: access_state,
    name,
    access_state,
    used_at: '2026-12-01T00:00:00Z',
  });

  it('shapes the rows and says where each person stands', async () => {
    const states = ['active', 'suspended', 'pending_rules', 'pending_invite', 'deletion_pending'];
    const { client, rpc } = clientReturning(
      ok([row('active', 'Rosa'), ...states.slice(1).map((s) => row(s))]),
    );
    const res = await listInviteUses(client, 7);
    expect(rpc).toHaveBeenCalledWith('list_invite_uses', { code_id: 7 });
    expect(res.ok && res.value[0]).toEqual({
      accountId: 'active',
      name: 'Rosa',
      standing: 'member',
      usedAt: '2026-12-01T00:00:00Z',
    });
    expect(res.ok && res.value.map((u) => u.standing)).toEqual([
      'member',
      'member',
      'joining',
      'joining',
      'leaving',
    ]);
  });

  it('passes on a refusal', async () => {
    const { client } = clientReturning(err('forbidden'));
    await expect(listInviteUses(client, 7)).resolves.toEqual(err('forbidden'));
  });
});

test.each([
  [14, '14'],
  [0, ''],
  [9999, '365'],
])('getInviteDefaultDays shows the setting %d as "%s"', async (setting, shown) => {
  const { client } = clientReturning(ok(setting));
  await expect(getInviteDefaultDays(client)).resolves.toEqual(ok(shown));
});

describe('listPendingAccounts', () => {
  it('shapes the rows', async () => {
    const { client, rpc } = clientReturning(
      ok([
        {
          account_id: 'a1',
          email: 'rosa@example.test',
          name: null,
          waiting_since: '2026-12-01T00:00:00Z',
        },
      ]),
    );
    await expect(listPendingAccounts(client)).resolves.toEqual(
      ok([
        { id: 'a1', email: 'rosa@example.test', name: null, waitingSince: '2026-12-01T00:00:00Z' },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_pending_accounts', {});
  });
});

describe('parseInviteForm', () => {
  const now = new Date('2026-12-18T12:00:00Z');

  it('reads the numbers and turns days into an expiry', () => {
    expect(parseInviteForm({ count: ' 5 ', uses: '2', days: '7' }, now)).toEqual({
      ok: true,
      value: { count: 5, maxUses: 2, expiresAt: new Date('2026-12-25T12:00:00Z') },
    });
  });

  it('leaves the expiry out when no days are given', () => {
    expect(parseInviteForm({ count: '1', uses: '1', days: '' }, now)).toEqual({
      ok: true,
      value: { count: 1, maxUses: 1 },
    });
  });

  it.each([
    [{ count: '0', uses: '1', days: '' }, ['count']],
    [{ count: '501', uses: '1', days: '' }, ['count']],
    [{ count: '2.5', uses: 'x', days: '' }, ['count', 'uses']],
    [{ count: '1', uses: '10001', days: '0' }, ['uses', 'days']],
    [{ count: '1', uses: '1', days: '366' }, ['days']],
  ])('names the fields that are out of range: %j', (form, fields) => {
    const res = parseInviteForm(form, now);
    expect(res.ok).toBe(false);
    expect(res.ok ? [] : res.fields).toEqual(fields);
  });
});

describe('listStaff', () => {
  const row = { account_id: 'a1', actor_id: 'm1', name: 'Ada', roles: ['admin', 'owner'] };

  it('lists the staff with their known roles', async () => {
    const { client, rpc } = clientReturning(ok([row, { ...row, actor_id: null, name: null }]));
    await expect(listStaff(client)).resolves.toEqual(
      ok([
        { accountId: 'a1', actorId: 'm1', name: 'Ada', roles: ['admin'] },
        { accountId: 'a1', actorId: null, name: null, roles: ['admin'] },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_staff', {});
  });

  it('searches members by a trimmed name, and sends no empty search', async () => {
    const { client, rpc } = clientReturning(ok([]));
    await listStaff(client, '  ada ');
    expect(rpc).toHaveBeenCalledWith('list_staff', { search: 'ada' });
    await listStaff(client, '   ');
    expect(rpc).toHaveBeenLastCalledWith('list_staff', {});
  });

  it('passes on a refusal', async () => {
    const { client } = clientReturning(err('forbidden'));
    await expect(listStaff(client)).resolves.toEqual(err('forbidden'));
  });
});

describe('setRole', () => {
  it('names or removes a role and says whether anything changed', async () => {
    const { client, rpc } = clientReturning(ok(true));
    await expect(setRole(client, 'a1', 'moderator', true)).resolves.toEqual(ok(true));
    expect(rpc).toHaveBeenCalledWith('set_role', {
      account: 'a1',
      role: 'moderator',
      granted: true,
    });
  });

  it('passes on the last-admin refusal', async () => {
    const { client } = clientReturning(err('last_admin'));
    await expect(setRole(client, 'a1', 'admin', false)).resolves.toEqual(err('last_admin'));
  });
});
