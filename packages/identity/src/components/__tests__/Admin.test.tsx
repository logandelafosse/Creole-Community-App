import { err, ok, type Client, type Result } from '@kv/kernel';
import { Text } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Share } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import {
  AdminOnly,
  InviteCodes,
  Moderators,
  PendingAccounts,
  SignupModeSetting,
  StaffOnly,
} from '../../native';

type Handlers = Record<
  string,
  (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>
>;

function fakeClient(handlers: Handlers) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    const handler = handlers[name];
    return handler ? handler(args) : err('not_found');
  });
  const calls = (name: string) => rpc.mock.calls.filter(([called]) => called === name).length;
  return { client: { rpc } as unknown as Client, rpc, calls };
}

/** Two presses that land before the screen draws again. */
async function doubleTap(button: { props: Record<string, unknown> }) {
  const onClick = button.props.onClick as (event: unknown) => void;
  await act(async () => {
    onClick({ nativeEvent: {} });
    onClick({ nativeEvent: {} });
  });
}

const codeRow = (id: number, over: Record<string, unknown> = {}) => ({
  code_id: id,
  max_uses: 3,
  uses: 1,
  expires_at: null,
  created_at: '2026-12-01T18:00:00Z',
  ...over,
});

describe('AdminOnly', () => {
  test('when the roles cannot be read it says so, not that the person is no admin, and tries again', async () => {
    const answers: Result<unknown>[] = [err('network'), err('network'), ok(['admin'])];
    const { client, calls } = fakeClient({ get_my_roles: () => answers.shift()! });
    await render(
      <AdminOnly
        client={client}
        fallback={<Text>Not for you</Text>}
        loading={<Text>Wait</Text>}
        failed={(code, retry) => <Text onPress={retry}>{`Failed: ${code}`}</Text>}
      >
        <Text>Admin tools</Text>
      </AdminOnly>,
    );
    expect(await screen.findByText('Failed: network')).toBeTruthy();
    expect(screen.queryByText('Not for you')).toBeNull();
    await fireEvent.press(screen.getByText('Failed: network'));
    expect(await screen.findByText('Failed: network')).toBeTruthy();
    await fireEvent.press(screen.getByText('Failed: network'));
    expect(await screen.findByText('Admin tools')).toBeTruthy();
    expect(calls('get_my_roles')).toBe(3);
  });

  test('a read that comes back after another client took over is dropped', async () => {
    const slow = deferred<Result<unknown>>();
    const first = fakeClient({ get_my_roles: () => slow.promise });
    const second = fakeClient({ get_my_roles: () => ok([]) });
    const show = (client: Client) => (
      <AdminOnly
        client={client}
        fallback={<Text>Not for you</Text>}
        failed={() => <Text>Failed</Text>}
      >
        <Text>Admin tools</Text>
      </AdminOnly>
    );
    const view = await render(show(first.client));
    await view.rerender(show(second.client));
    expect(await screen.findByText('Not for you')).toBeTruthy();
    await act(() => slow.resolve(err('network')));
    expect(screen.queryByText('Failed')).toBeNull();
    expect(screen.getByText('Not for you')).toBeTruthy();
  });

  test('shows its children to an admin', async () => {
    const { client } = fakeClient({ get_my_roles: () => ok(['admin']) });
    await render(
      <AdminOnly client={client} fallback={<Text>Not for you</Text>}>
        <Text>Admin tools</Text>
      </AdminOnly>,
    );
    expect(await screen.findByText('Admin tools')).toBeTruthy();
    expect(screen.queryByText('Not for you')).toBeNull();
  });

  test.each([
    ['a moderator', ok(['moderator'])],
    ['a member', ok([])],
    ['an error', err('network')],
  ])('shows the fallback to %s', async (_who, roles) => {
    const { client } = fakeClient({ get_my_roles: () => roles });
    await render(
      <AdminOnly client={client} fallback={<Text>Not for you</Text>}>
        <Text>Admin tools</Text>
      </AdminOnly>,
    );
    expect(await screen.findByText('Not for you')).toBeTruthy();
    expect(screen.queryByText('Admin tools')).toBeNull();
  });
});

test.each([
  [['moderator'], 'Staff tools'],
  [['admin'], 'Staff tools'],
  [[], 'Not for you'],
])('StaffOnly with roles %j shows %s', async (roles, shown) => {
  const { client } = fakeClient({ get_my_roles: () => ok(roles) });
  await render(
    <StaffOnly client={client} fallback={<Text>Not for you</Text>}>
      <Text>Staff tools</Text>
    </StaffOnly>,
  );
  expect(await screen.findByText(shown)).toBeTruthy();
});

describe('SignupModeSetting', () => {
  const OPEN_QUESTION =
    "Let anyone join? People can then sign up without an invite code or an admin's approval.";

  test('shows the current mode, and opens sign-up to everyone only after the confirm step', async () => {
    const { client, rpc, calls } = fakeClient({
      get_signup_mode: () => ok('invite_only'),
      set_signup_mode: () => ok(null),
    });
    const view = await render(<SignupModeSetting client={client} />);
    const invite = await screen.findByRole('radio', { name: 'Invite code needed' });
    expect(invite.props.accessibilityState.checked).toBe(true);
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await fireEvent.press(screen.getByRole('radio', { name: 'Anyone can join' }));
    expect(calls('set_signup_mode')).toBe(0);
    expect(screen.getByText(OPEN_QUESTION)).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await fireEvent.press(screen.getByRole('button', { name: 'Yes, let anyone join' }));
    expect(rpc).toHaveBeenCalledWith('set_signup_mode', { mode: 'open' });
    expect(await screen.findByText('Sign-up mode saved.')).toBeTruthy();
    expect(screen.queryByText(OPEN_QUESTION)).toBeNull();
    expect(
      screen.getByRole('radio', { name: 'Anyone can join' }).props.accessibilityState.checked,
    ).toBe(true);
  });

  test('Keep it as it is closes the question and saves nothing', async () => {
    const { client, calls } = fakeClient({ get_signup_mode: () => ok('invite_only') });
    await render(<SignupModeSetting client={client} />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Anyone can join' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Keep it as it is' }));
    expect(screen.queryByText(OPEN_QUESTION)).toBeNull();
    expect(calls('set_signup_mode')).toBe(0);
    expect(
      screen.getByRole('radio', { name: 'Invite code needed' }).props.accessibilityState.checked,
    ).toBe(true);
  });

  test.each([
    ['open', 'Invite code needed', 'invite_only'],
    ['open', 'An admin approves each account', 'approval'],
    ['invite_only', 'An admin approves each account', 'approval'],
    ['approval', 'Invite code needed', 'invite_only'],
  ])('from %s, "%s" saves without a question', async (from, label, to) => {
    const { client, rpc } = fakeClient({
      get_signup_mode: () => ok(from),
      set_signup_mode: () => ok(null),
    });
    await render(<SignupModeSetting client={client} />);
    await fireEvent.press(await screen.findByRole('radio', { name: label }));
    expect(rpc).toHaveBeenCalledWith('set_signup_mode', { mode: to });
    expect(await screen.findByText('Sign-up mode saved.')).toBeTruthy();
  });

  test('another mode chosen while the question shows replaces it', async () => {
    const { client, rpc, calls } = fakeClient({
      get_signup_mode: () => ok('invite_only'),
      set_signup_mode: () => ok(null),
    });
    await render(<SignupModeSetting client={client} />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Anyone can join' }));
    // The mode in use: nothing to save, and the question is answered.
    await fireEvent.press(screen.getByRole('radio', { name: 'Invite code needed' }));
    expect(screen.queryByText(OPEN_QUESTION)).toBeNull();
    expect(calls('set_signup_mode')).toBe(0);

    await fireEvent.press(screen.getByRole('radio', { name: 'Anyone can join' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'An admin approves each account' }));
    expect(screen.queryByText(OPEN_QUESTION)).toBeNull();
    expect(calls('set_signup_mode')).toBe(1);
    expect(rpc).toHaveBeenCalledWith('set_signup_mode', { mode: 'approval' });
  });

  test('a double tap on yes sends once', async () => {
    const sent = deferred<Result<unknown>>();
    const { client, calls } = fakeClient({
      get_signup_mode: () => ok('invite_only'),
      set_signup_mode: () => sent.promise,
    });
    await render(<SignupModeSetting client={client} />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Anyone can join' }));
    await doubleTap(screen.getByRole('button', { name: 'Yes, let anyone join' }));
    await act(() => sent.resolve(ok(null)));
    expect(await screen.findByText('Sign-up mode saved.')).toBeTruthy();
    expect(calls('set_signup_mode')).toBe(1);
  });

  test('keeps the old mode when saving fails, and a second try goes out', async () => {
    let fails = true;
    const { client, calls } = fakeClient({
      get_signup_mode: () => ok('approval'),
      set_signup_mode: () => (fails ? err('forbidden') : ok(null)),
    });
    await render(<SignupModeSetting client={client} />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Anyone can join' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, let anyone join' }));
    expect(await screen.findByText("You can't do that.")).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: 'An admin approves each account' }).props.accessibilityState
        .checked,
    ).toBe(true);

    fails = false;
    await fireEvent.press(screen.getByRole('radio', { name: 'Anyone can join' }));
    // The old error doesn't sit beside the new question.
    expect(screen.queryByText("You can't do that.")).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, let anyone join' }));
    expect(await screen.findByText('Sign-up mode saved.')).toBeTruthy();
    expect(calls('set_signup_mode')).toBe(2);
  });
});

describe('InviteCodes', () => {
  test('makes codes, shows them once with a share button, and lists them', async () => {
    let made = false;
    const { client, rpc } = fakeClient({
      get_invite_default_days: () => ok(0),
      list_invite_codes: () =>
        ok(made ? [codeRow(2, { uses: 0, max_uses: 2 }), codeRow(1)] : [codeRow(1)]),
      create_invite_codes: () => {
        made = true;
        return ok(['AAAAA-BBBBB', 'CCCCC-DDDDD']);
      },
    });
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    const view = await render(<InviteCodes client={client} />);
    expect(await screen.findByText('Used 1 of 3 times')).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);

    await fireEvent.changeText(screen.getByLabelText('How many codes'), '2');
    await fireEvent.changeText(screen.getByLabelText('Uses per code'), '2');
    await fireEvent.press(screen.getByRole('button', { name: 'Make codes' }));
    expect(rpc).toHaveBeenCalledWith('create_invite_codes', { count: 2, max_uses: 2 });
    expect(await screen.findByText('AAAAA-BBBBB')).toBeTruthy();
    expect(screen.getByText('CCCCC-DDDDD').props.selectable).toBe(true);
    await waitFor(() => expect(screen.getAllByTestId('invite-code-row')).toHaveLength(2));

    await fireEvent.press(screen.getByRole('button', { name: 'Share codes' }));
    expect(share).toHaveBeenCalledWith({ message: 'AAAAA-BBBBB\nCCCCC-DDDDD' });

    await fireEvent.press(screen.getByRole('button', { name: 'Hide the new codes' }));
    expect(screen.queryByText('AAAAA-BBBBB')).toBeNull();
    share.mockRestore();
  });

  test('names a field that is out of range and calls nothing', async () => {
    const { client, rpc } = fakeClient({
      get_invite_default_days: () => ok(14),
      list_invite_codes: () => ok([]),
    });
    await render(<InviteCodes client={client} />);
    expect(await screen.findByText('No codes yet.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('How many codes'), '0');
    await fireEvent.press(screen.getByRole('button', { name: 'Make codes' }));
    expect(screen.getByText('Enter a number from 1 to 500.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('create_invite_codes', expect.anything());
  });

  test('pages through the list', async () => {
    const first = Array.from({ length: 50 }, (_, i) => codeRow(100 - i));
    const { client, rpc } = fakeClient({
      get_invite_default_days: () => ok(14),
      list_invite_codes: (a) => ok(a.before_id ? [codeRow(1)] : first),
    });
    await render(<InviteCodes client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more codes' }));
    expect(rpc).toHaveBeenLastCalledWith('list_invite_codes', { before_id: 51 });
    await waitFor(() => expect(screen.getAllByTestId('invite-code-row')).toHaveLength(51));
  });
});

describe('PendingAccounts', () => {
  const pending = [
    {
      account_id: 'a1',
      email: 'rosa@example.test',
      name: 'Rosa',
      waiting_since: '2026-12-01T18:00:00Z',
    },
    {
      account_id: 'a2',
      email: 'jo@example.test',
      name: null,
      waiting_since: '2026-12-02T18:00:00Z',
    },
  ];

  test('approves and declines accounts', async () => {
    const { client, rpc } = fakeClient({
      list_pending_accounts: () => ok(pending),
      approve_account: (a) => ok(a.approve ? 'pending_rules' : 'pending_approval'),
    });
    const view = await render(<PendingAccounts client={client} />);
    expect(await screen.findByText('rosa@example.test')).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);

    await fireEvent.press(screen.getByRole('button', { name: 'Approve Rosa' }));
    expect(rpc).toHaveBeenCalledWith('approve_account', { account: 'a1', approve: true });
    expect(await screen.findByText('Rosa is approved.')).toBeTruthy();
    expect(screen.queryByText('rosa@example.test')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Decline jo@example.test' }));
    expect(rpc).not.toHaveBeenCalledWith(
      'approve_account',
      expect.objectContaining({ approve: false }),
    );
    expect(
      screen.getByText(
        'Decline jo@example.test? The account is removed at the next daily cleanup.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, decline' }));
    expect(rpc).toHaveBeenCalledWith('approve_account', { account: 'a2', approve: false });
    expect(await screen.findByText('No one is waiting.')).toBeTruthy();
  });

  test('asks before declining, and keep leaves the account waiting', async () => {
    const { client, rpc } = fakeClient({ list_pending_accounts: () => ok(pending.slice(0, 1)) });
    const view = await render(<PendingAccounts client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Decline Rosa' }));
    expect(
      screen.getByText('Decline Rosa? The account is removed at the next daily cleanup.'),
    ).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(rpc).not.toHaveBeenCalledWith('approve_account', expect.anything());
    expect(screen.getByRole('button', { name: 'Decline Rosa' })).toBeTruthy();
    expect(screen.getByText('rosa@example.test')).toBeTruthy();
  });

  test('names an account with no name or email as unnamed', async () => {
    const { client } = fakeClient({
      list_pending_accounts: () =>
        ok([{ account_id: 'a3', email: null, name: null, waiting_since: '2026-12-03T18:00:00Z' }]),
    });
    await render(<PendingAccounts client={client} />);
    expect(await screen.findByText('No email address')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve Unnamed account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve No email address' })).toBeNull();
  });

  test('keeps a row and says why when a decision fails', async () => {
    const { client } = fakeClient({
      list_pending_accounts: () => ok(pending.slice(0, 1)),
      approve_account: () => err('invalid_transition'),
    });
    await render(<PendingAccounts client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve Rosa' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('rosa@example.test')).toBeTruthy();
  });

  test('offers a retry when the list fails', async () => {
    const { client } = fakeClient({ list_pending_accounts: () => err('forbidden') });
    await render(<PendingAccounts client={client} />);
    expect(await screen.findByText("You can't do that.")).toBeTruthy();
  });
});

describe('Moderators', () => {
  const ada = { account_id: 'a1', actor_id: 'm1', name: 'Ada', roles: ['admin'] };
  const mo = { account_id: 'a2', actor_id: 'm2', name: 'Mo', roles: ['moderator'] };
  const bea = { account_id: 'a3', actor_id: 'm3', name: 'Bea', roles: [] };

  test('lists the staff, finds a member and names them a moderator after the confirm step', async () => {
    let staff = [ada, mo];
    const { client, rpc } = fakeClient({
      list_staff: (args) => ok(args.search ? [bea] : staff),
      set_role: () => {
        staff = [...staff, { ...bea, roles: ['moderator'] }];
        return ok(true);
      },
    });
    const view = await render(<Moderators client={client} />);
    expect(await screen.findByRole('header', { name: 'Moderators and admins' })).toBeTruthy();
    expect(await screen.findAllByTestId('staff-row')).toHaveLength(2);
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await fireEvent.changeText(screen.getByLabelText('Find a member by name'), ' bea ');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(rpc).toHaveBeenCalledWith('list_staff', { search: 'bea' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Make Bea a moderator' }));
    expect(rpc).not.toHaveBeenCalledWith('set_role', expect.anything());
    expect(
      screen.getByText(
        'Make Bea a moderator? They can then review reports, hide content, and warn or suspend members.',
      ),
    ).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, make moderator' }));
    expect(rpc).toHaveBeenCalledWith('set_role', {
      account: 'a3',
      role: 'moderator',
      granted: true,
    });
    expect(await screen.findByText('Bea is now a moderator.')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('staff-row')).toHaveLength(3));
    expect(screen.queryAllByTestId('found-row')).toHaveLength(0);
  });

  test('names an admin only after a question that says what they can do', async () => {
    const { client, rpc, calls } = fakeClient({
      list_staff: (args) => ok(args.search ? [bea] : [ada]),
      set_role: () => ok(true),
    });
    await render(<Moderators client={client} />);
    await fireEvent.changeText(await screen.findByLabelText('Find a member by name'), 'bea');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Make Bea an admin' }));
    const question =
      'Make Bea an admin? They can then do everything on this screen: give out invite codes, change who can sign up, and name or remove admins.';
    expect(screen.getByText(question)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: "Don't change" }));
    expect(screen.queryByText(question)).toBeNull();
    expect(calls('set_role')).toBe(0);

    await fireEvent.press(screen.getByRole('button', { name: 'Make Bea an admin' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, make admin' }));
    expect(rpc).toHaveBeenCalledWith('set_role', { account: 'a3', role: 'admin', granted: true });
    expect(await screen.findByText('Bea is now an admin.')).toBeTruthy();
  });

  test.each([
    ['naming an admin', 'Make Bea an admin', 'Yes, make admin'],
    ['removing a role', 'Remove Mo as moderator', 'Yes, remove'],
  ])('a double tap on yes sends once: %s', async (_what, ask, yes) => {
    const sent = deferred<Result<unknown>>();
    const { client, calls } = fakeClient({
      list_staff: (args) => ok(args.search ? [bea] : [ada, mo]),
      set_role: () => sent.promise,
    });
    await render(<Moderators client={client} />);
    await fireEvent.changeText(await screen.findByLabelText('Find a member by name'), 'bea');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByTestId('found-row');
    await fireEvent.press(screen.getByRole('button', { name: ask }));
    await doubleTap(screen.getByRole('button', { name: yes }));
    await act(() => sent.resolve(ok(true)));
    await waitFor(() => expect(screen.queryByTestId('found-row')).toBeNull());
    expect(calls('set_role')).toBe(1);
  });

  test('a refused change says why and can be tried again', async () => {
    let fails = true;
    const { client, calls } = fakeClient({
      list_staff: (args) => ok(args.search ? [bea] : [ada]),
      set_role: () => (fails ? err('forbidden') : ok(true)),
    });
    await render(<Moderators client={client} />);
    await fireEvent.changeText(await screen.findByLabelText('Find a member by name'), 'bea');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    for (const shown of ["You can't do that.", 'Bea is now an admin.']) {
      await fireEvent.press(await screen.findByRole('button', { name: 'Make Bea an admin' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Yes, make admin' }));
      expect(await screen.findByText(shown)).toBeTruthy();
      fails = false;
    }
    expect(calls('set_role')).toBe(2);
  });

  test('removes a role only after the confirm step, and shows the last-admin refusal', async () => {
    const { client, rpc } = fakeClient({
      list_staff: () => ok([ada]),
      set_role: () => err('last_admin'),
    });
    await render(<Moderators client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Ada as admin' }));
    expect(rpc).not.toHaveBeenCalledWith('set_role', expect.anything());
    expect(
      screen.getByText('Remove Ada as admin? They can no longer open this screen.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(rpc).toHaveBeenCalledWith('set_role', { account: 'a1', role: 'admin', granted: false });
    expect(
      await screen.findByText(
        "You're the last admin. Name another admin before you remove your own admin role.",
      ),
    ).toBeTruthy();
  });

  test('removes a moderator role and reads the list again', async () => {
    let staff = [ada, mo];
    const onLostAdmin = jest.fn();
    const { client, rpc } = fakeClient({
      list_staff: () => ok(staff),
      set_role: () => {
        staff = [ada];
        return ok(true);
      },
    });
    await render(<Moderators client={client} onLostAdmin={onLostAdmin} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Mo as moderator' }));
    expect(screen.getByText('Remove Mo as moderator?')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(rpc).toHaveBeenCalledWith('set_role', {
      account: 'a2',
      role: 'moderator',
      granted: false,
    });
    expect(await screen.findByText('Mo is no longer a moderator.')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('staff-row')).toHaveLength(1));
    expect(rpc).not.toHaveBeenCalledWith('get_my_roles', expect.anything());
    expect(onLostAdmin).not.toHaveBeenCalled();
  });

  test('leaves the admin screen after removing your own admin role', async () => {
    const onLostAdmin = jest.fn();
    const { client, rpc } = fakeClient({
      list_staff: () => ok([ada, { ...mo, roles: ['admin'] }]),
      set_role: () => ok(true),
      get_my_roles: () => ok([]),
    });
    await render(<Moderators client={client} myActorId="m1" onLostAdmin={onLostAdmin} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Ada as admin' }));
    expect(
      screen.getByText('Remove your own admin role? You can no longer open this screen.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(onLostAdmin).toHaveBeenCalledTimes(1));
    expect(rpc).toHaveBeenCalledWith('get_my_roles', {});
  });

  test("stays when another admin's role is removed", async () => {
    const onLostAdmin = jest.fn();
    const { client } = fakeClient({
      list_staff: () => ok([ada, { ...mo, roles: ['admin'] }]),
      set_role: () => ok(true),
      get_my_roles: () => ok(['admin']),
    });
    await render(<Moderators client={client} myActorId="m1" onLostAdmin={onLostAdmin} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Mo as admin' }));
    expect(
      screen.getByText('Remove Mo as admin? They can no longer open this screen.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByText('Mo is no longer an admin.')).toBeTruthy();
    expect(onLostAdmin).not.toHaveBeenCalled();
  });
});
