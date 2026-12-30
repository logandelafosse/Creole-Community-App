import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { clearChanges, hidingChanged, moment } from '@/changes';
import { useGroupsVersion } from '@/groups/changed';
import { ManageGroup } from '@/groups/ManageGroup';
import { clearAvatarCache } from '@/media/avatars';

jest.mock('@kv/media/native', () => ({
  pickPhoto: async () => ({ ok: true, value: 'file:///porch.jpg' }),
  uploadFromDevice: async () => ({ ok: true, value: 'p1' }),
}));

type Handler = (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>;

const view = (role: string) => ({
  group_id: 'g1',
  name: 'Porch Talk',
  description: null,
  photo_media_id: null,
  visibility: 'private',
  join_policy: 'approval',
  member_count: 3,
  my_role: role,
  requested: false,
  may_read: true,
  may_post: true,
  may_join: false,
  may_leave: role !== 'owner',
  may_see_members: true,
});

const person = (id: string, name: string, role: string) => ({
  actor_id: id,
  kind: 'member',
  name,
  avatar_media_id: null,
  hidden: false,
  role,
  joined_at: '2026-12-01T00:00:00Z',
});

const ask = (id: string, name: string) => ({
  request_id: id,
  actor_id: `a-${id}`,
  kind: 'member',
  name,
  avatar_media_id: null,
  hidden: false,
  created_at: '2026-12-10T00:00:00Z',
});

function fakeClient(role: string, handlers: Record<string, Handler> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    const all: Record<string, Handler> = {
      group_view: () => ok([view(role)]),
      list_join_requests: () => ok([ask('r1', 'Rae')]),
      group_members: () =>
        ok([
          person('o', 'Olive', 'owner'),
          person('g', 'Gus', 'organizer'),
          person('m', 'Max', 'member'),
        ]),
      decide_join_request: () => ok(null),
      remove_member: () => ok(null),
      set_organizer: () => ok(null),
      ...handlers,
    };
    return (await all[name]?.(args)) ?? err('not_found');
  });
  return { client: { rpc, view: async () => ok([]) } as unknown as Client, calls };
}

let changes: number[] = [];
function Changes() {
  changes.push(useGroupsVersion());
  return null;
}

async function show(client: Client | null) {
  return render(
    <>
      <ManageGroup client={client} groupId="g1" />
      <PortalHost />
      <Changes />
    </>,
  );
}

const sent = (calls: [string, Record<string, unknown>][], name: string) =>
  calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
  changes = [];
  clearAvatarCache();
  clearChanges();
});

describe('ManageGroup', () => {
  test('the owner sees requests and members, with organizer choices for each', async () => {
    const { client } = fakeClient('owner');
    const { toJSON } = await show(client);
    expect(await screen.findByRole('header', { name: 'Join requests' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve Rae' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Decline Rae' })).toBeTruthy();
    expect(screen.getByLabelText('Olive, Owner')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove Olive' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Gus' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Gus as organizer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make Max an organizer' })).toBeTruthy();
    expect(unlabeledControls(toJSON())).toEqual([]);
    expect(smallTouchTargets(toJSON())).toEqual([]);
  });

  test('an organizer removes members only, and names nobody', async () => {
    const { client } = fakeClient('organizer');
    await show(client);
    expect(await screen.findByRole('button', { name: 'Remove Max' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove Gus' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make Max an organizer' })).toBeNull();
    expect(screen.queryByRole('button', { name: /as organizer/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a photo' })).toBeTruthy();
  });

  test('someone I just blocked leaves the members', async () => {
    const { client } = fakeClient('owner');
    await show(client);
    expect(await screen.findByLabelText('Max, Member')).toBeTruthy();
    await act(async () => hidingChanged('m', { blocking: true }, moment()));
    expect(screen.queryByLabelText('Max, Member')).toBeNull();
    expect(screen.getByLabelText('Gus, Organizer')).toBeTruthy();
  });

  test('a member is told only organizers manage the group', async () => {
    const { client, calls } = fakeClient('member');
    await show(client);
    expect(await screen.findByText("Only the group's organizers can manage it.")).toBeTruthy();
    expect(sent(calls, 'list_join_requests')).toEqual([]);
    expect(screen.queryByRole('button', { name: /photo/ })).toBeNull();
  });

  test('approving reads the lists again and tells the groups lists', async () => {
    let waiting = true;
    const { client, calls } = fakeClient('owner', {
      list_join_requests: () => ok(waiting ? [ask('r1', 'Rae')] : []),
      decide_join_request: () => {
        waiting = false;
        return ok(null);
      },
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve Rae' }));
    expect(await screen.findByText('No one is waiting to join.')).toBeTruthy();
    expect(sent(calls, 'decide_join_request')).toEqual([{ request: 'r1', approve: true }]);
    expect(sent(calls, 'list_join_requests')).toHaveLength(2);
    expect(new Set(changes).size).toBe(2);
  });

  test('declining sends approve false', async () => {
    const { client, calls } = fakeClient('organizer');
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Decline Rae' }));
    await waitFor(() =>
      expect(sent(calls, 'decide_join_request')).toEqual([{ request: 'r1', approve: false }]),
    );
  });

  test('Remove asks first; Cancel removes nobody', async () => {
    const { client, calls } = fakeClient('owner');
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Max' }));
    expect(screen.getByText('Remove Max from Porch Talk?')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(sent(calls, 'remove_member')).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Max' }));
    await fireEvent.press(screen.getByTestId('manage-remove-confirm'));
    await waitFor(() =>
      expect(sent(calls, 'remove_member')).toEqual([{ group: 'g1', actor: 'm' }]),
    );
    await waitFor(() => expect(new Set(changes).size).toBe(2));
  });

  test('the owner names and removes organizers', async () => {
    const { client, calls } = fakeClient('owner');
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Make Max an organizer' }));
    await waitFor(() => expect(sent(calls, 'set_organizer')).toHaveLength(1));
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Gus as organizer' }));
    await waitFor(() =>
      expect(sent(calls, 'set_organizer')).toEqual([
        { group: 'g1', actor: 'm', on: true },
        { group: 'g1', actor: 'g', on: false },
      ]),
    );
  });

  test('two quick presses decide once', async () => {
    let finish: () => void = () => undefined;
    const { client, calls } = fakeClient('owner', {
      decide_join_request: () =>
        new Promise((resolve) => {
          finish = () => resolve(ok(null));
        }),
    });
    await show(client);
    const approve = await screen.findByRole('button', { name: 'Approve Rae' });
    await act(async () => {
      fireEvent.press(approve);
      fireEvent.press(approve);
    });
    await act(async () => finish());
    expect(sent(calls, 'decide_join_request')).toHaveLength(1);
  });

  test('a refusal is explained and nothing is read again', async () => {
    const { client, calls } = fakeClient('owner', {
      decide_join_request: () => err('forbidden'),
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve Rae' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText("You can't do that.")).toBeTruthy();
    expect(sent(calls, 'list_join_requests')).toHaveLength(1);
    expect(new Set(changes).size).toBe(1);
  });

  test('a request already answered is explained, and the lists are read again', async () => {
    let waiting = true;
    let release: () => void = () => undefined;
    const { client, calls } = fakeClient('owner', {
      list_join_requests: () =>
        waiting
          ? ok([ask('r1', 'Rae')])
          : new Promise((resolve) => {
              release = () => resolve(ok([]));
            }),
      decide_join_request: () => {
        waiting = false;
        return err('already_decided');
      },
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve Rae' }));
    await waitFor(() => expect(sent(calls, 'list_join_requests')).toHaveLength(2));
    // Until the new read is in, the buttons stay off.
    expect(screen.getByRole('button', { name: 'Decline Rae' })).toBeDisabled();
    await act(async () => release());
    expect(await screen.findByText('No one is waiting to join.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve Rae' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Another organizer already answered this request.',
    );
    expect(new Set(changes).size).toBe(1);
  });

  test('a member already removed is explained, and the lists are read again', async () => {
    let there = true;
    const { client, calls } = fakeClient('owner', {
      group_members: () =>
        ok([person('o', 'Olive', 'owner'), ...(there ? [person('m', 'Max', 'member')] : [])]),
      remove_member: () => {
        there = false;
        return err('not_found');
      },
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove Max' }));
    await fireEvent.press(screen.getByTestId('manage-remove-confirm'));
    await waitFor(() => expect(sent(calls, 'group_members')).toHaveLength(2));
    expect(sent(calls, 'list_join_requests')).toHaveLength(2);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't find that. It may have been removed.",
    );
    expect(screen.queryByRole('button', { name: 'Remove Max' })).toBeNull();
    expect(new Set(changes).size).toBe(1);
  });

  // A server that keeps the group's photo, for the tests of the photo beside the lists.
  function withPhoto(first: string | null, handlers: Record<string, Handler> = {}) {
    const server = { photo: first };
    const made = fakeClient('owner', {
      group_view: () => ok([{ ...view('owner'), photo_media_id: server.photo }]),
      set_group_photo: ({ photo }) => {
        server.photo = (photo as string | undefined) ?? null;
        return ok(null);
      },
      ...handlers,
    });
    return { ...made, server };
  }
  const press = async (name: string) =>
    fireEvent.press(await screen.findByRole('button', { name }));

  test('a read that began before a photo was set brings no old photo back', async () => {
    let late: () => void = () => {};
    let hold = false;
    const { client } = withPhoto(null, {
      list_join_requests: () => {
        const answer = ok([ask('r1', 'Rae')]);
        return hold ? new Promise((resolve) => (late = () => resolve(answer))) : answer;
      },
    });
    await show(client);
    await screen.findByRole('button', { name: 'Add a photo' });
    hold = true; // The read after this decision ends only once the photo is set.
    await press('Decline Rae');
    await press('Add a photo');
    await screen.findByRole('button', { name: 'Change photo' });
    await act(async () => late());
    expect(screen.getByRole('button', { name: 'Change photo' })).toBeTruthy();
    // The lists started afresh, so their buttons work again.
    expect(screen.getByRole('button', { name: 'Approve Rae' })).toBeEnabled();
  });

  test('a photo set here is forgotten once a later read has none, as before it', async () => {
    const { client, server } = withPhoto(null);
    await show(client);
    await press('Add a photo');
    await press('Make Max an organizer');
    await screen.findByRole('button', { name: 'Change photo' });
    server.photo = null; // Another organizer removed it.
    await press('Make Max an organizer');
    expect(await screen.findByRole('button', { name: 'Add a photo' })).toBeTruthy();
  });

  test('a photo step with no answer shows what the server has', async () => {
    const { client, server } = withPhoto('p1', {
      set_group_photo: () => {
        server.photo = null;
        return err('network');
      },
    });
    await show(client);
    await press('Remove photo');
    await fireEvent.press(screen.getByTestId('manage-photo-remove-confirm'));
    expect(await screen.findByRole('button', { name: 'Add a photo' })).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  test('a photo step leaves an open question and a running decision alone', async () => {
    let answer: (value: Result<unknown>) => void = () => {};
    const { client } = withPhoto(null, {
      decide_join_request: () => new Promise((resolve) => (answer = resolve)),
    });
    await show(client);
    await press('Remove Max');
    await press('Approve Rae');
    await press('Add a photo');
    await screen.findByRole('button', { name: 'Change photo' });
    expect(screen.getByText('Remove Max from Porch Talk?')).toBeTruthy();
    await act(async () => answer(err('network')));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('the group name is a header', async () => {
    const { client } = fakeClient('owner');
    await show(client);
    expect(await screen.findByRole('header', { name: 'Porch Talk' })).toBeTruthy();
  });

  test('a failed read retries', async () => {
    let fail = true;
    const { client } = fakeClient('owner', {
      list_join_requests: () => (fail ? err('network') : ok([])),
    });
    await show(client);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fail = false;
    await fireEvent.press(retry);
    expect(await screen.findByText('No one is waiting to join.')).toBeTruthy();
  });

  test('no client says the service is unavailable', async () => {
    await show(null);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
