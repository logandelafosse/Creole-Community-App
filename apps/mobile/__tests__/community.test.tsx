import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { GroupsBrowser } from '@/groups/GroupsBrowser';
import { groupsChanged } from '@/groups/changed';
import { clearAvatarCache } from '@/media/avatars';

type Rpc = (name: string, args: Record<string, unknown>) => unknown;

const groupRow = (id: string, name: string, more: Record<string, unknown> = {}) => ({
  group_id: id,
  name,
  description: null,
  photo_media_id: null,
  visibility: 'public',
  join_policy: 'open',
  member_count: 3,
  my_role: null,
  ...more,
});

function fakeClient(rpcImpl: Rpc) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => rpcImpl(name, args));
  const view = jest.fn(async () => ok([]));
  return { client: { rpc, view } as unknown as Client, rpc };
}

beforeEach(() => clearAvatarCache());

function show(client: Client | null, onOpenGroup = jest.fn(), onStartGroup = jest.fn()) {
  return render(
    <GroupsBrowser
      client={client}
      onOpenGroup={onOpenGroup}
      onEvents={jest.fn()}
      onStartGroup={onStartGroup}
    />,
  );
}

describe('GroupsBrowser', () => {
  test('Start a group opens the create screen', async () => {
    const { client } = fakeClient(() => ok([]));
    const onStartGroup = jest.fn();
    await show(client, jest.fn(), onStartGroup);
    await fireEvent.press(screen.getByRole('button', { name: 'Start a group' }));
    expect(onStartGroup).toHaveBeenCalled();
  });

  test('Find people opens the list of members by profession', async () => {
    const onPeople = jest.fn();
    await render(
      <GroupsBrowser
        client={fakeClient(() => ok([])).client}
        onOpenGroup={jest.fn()}
        onEvents={jest.fn()}
        onStartGroup={jest.fn()}
        onPeople={onPeople}
      />,
    );
    await fireEvent.press(screen.getByTestId('community-people'));
    expect(onPeople).toHaveBeenCalled();
  });

  test('lists every group to start with and opens one', async () => {
    const { client, rpc } = fakeClient(() =>
      ok([
        groupRow('g1', 'Fiddle Circle', { visibility: 'private', description: 'Tunes.' }),
        groupRow('g2', 'Porch Talk', { my_role: 'member' }),
      ]),
    );
    const onOpenGroup = jest.fn();
    const view = await show(client, onOpenGroup);
    const row = await screen.findByRole('button', {
      name: 'Fiddle Circle, Private group, Members: 3',
    });
    expect(screen.getByRole('button', { name: 'Porch Talk, Public group, Members: 3, Member' }));
    expect(rpc).toHaveBeenCalledWith('search_groups', { search: '', page_size: 30 });
    await fireEvent.press(row);
    expect(onOpenGroup).toHaveBeenCalledWith('g1');
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('searches as I type and says when nothing matches', async () => {
    const { client, rpc } = fakeClient((_n, args) =>
      ok(args.search === '' ? [groupRow('g1', 'Fiddle Circle')] : []),
    );
    await show(client);
    await screen.findByText('Fiddle Circle');
    await fireEvent.changeText(screen.getByLabelText('Search groups'), 'zydeco');
    expect(await screen.findByText('No groups match your search.')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('search_groups', { search: 'zydeco', page_size: 30 });
    expect(screen.queryByText('Fiddle Circle')).toBeNull();
  });

  test('shows more after a full page', async () => {
    const first = Array.from({ length: 30 }, (_, i) => groupRow(`g${i}`, `Group ${i}`));
    const { client, rpc } = fakeClient((_n, args) =>
      ok(args.cursor_id ? [groupRow('last', 'Zydeco Fans')] : first),
    );
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more groups' }));
    expect(await screen.findByText('Zydeco Fans')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('search_groups', {
      search: '',
      page_size: 30,
      cursor_name: 'Group 29',
      cursor_id: 'g29',
    });
    expect(screen.queryByRole('button', { name: 'Show more groups' })).toBeNull();
  });

  test('says why the list failed and tries again', async () => {
    let fail = true;
    const { client } = fakeClient(() => (fail ? err('offline') : ok([groupRow('g1', 'Porch')])));
    await show(client);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fail = false;
    await fireEvent.press(retry);
    await waitFor(() => expect(screen.getByText('Porch')).toBeTruthy());
  });

  test('an older search that answers late does not replace a newer one', async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    const { client } = fakeClient((_n, args) =>
      args.search === ''
        ? new Promise((resolve) => (answerFirst = resolve))
        : ok([groupRow('g2', 'Zydeco Fans')]),
    );
    await show(client);
    await fireEvent.changeText(screen.getByLabelText('Search groups'), 'zydeco');
    expect(await screen.findByText('Zydeco Fans')).toBeTruthy();
    await act(async () => answerFirst(ok([groupRow('g1', 'Fiddle Circle')])));
    expect(screen.queryByText('Fiddle Circle')).toBeNull();
    expect(screen.getByText('Zydeco Fans')).toBeTruthy();
  });

  test('while a new search waits, the list keeps its own wording and has no Show more', async () => {
    const first = Array.from({ length: 30 }, (_, i) => groupRow(`g${i}`, `Group ${i}`));
    let answer: ((value: unknown) => void) | null = null;
    const { client } = fakeClient((_n, args) =>
      args.search === '' ? ok(first) : new Promise((resolve) => (answer = resolve)),
    );
    await show(client);
    expect(await screen.findByRole('button', { name: 'Show more groups' })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Search groups'), 'zydeco');
    expect(screen.queryByRole('button', { name: 'Show more groups' })).toBeNull();
    expect(screen.getByText('Group 0')).toBeTruthy();
    await waitFor(() => expect(answer).not.toBeNull());
    await act(async () => answer?.(ok([])));
    expect(await screen.findByText('No groups match your search.')).toBeTruthy();
  });

  test('with nothing yet for a new search, the empty list still reads as no groups', async () => {
    const { client } = fakeClient((_n, args) =>
      args.search === '' ? ok([]) : new Promise(() => undefined),
    );
    await show(client);
    expect(await screen.findByText('No groups yet.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Search groups'), 'zydeco');
    expect(screen.getByText('No groups yet.')).toBeTruthy();
    expect(screen.queryByText('No groups match your search.')).toBeNull();
  });

  test('reads the list again after a join or leave elsewhere', async () => {
    let role: string | null = null;
    const { client } = fakeClient(() => ok([groupRow('g1', 'Porch', { my_role: role })]));
    await show(client);
    expect(
      await screen.findByRole('button', { name: 'Porch, Public group, Members: 3' }),
    ).toBeTruthy();
    role = 'member';
    await act(async () => groupsChanged());
    expect(
      await screen.findByRole('button', { name: 'Porch, Public group, Members: 3, Member' }),
    ).toBeTruthy();
  });

  test('with no groups at all it says so', async () => {
    const { client } = fakeClient(() => ok([]));
    await show(client);
    expect(await screen.findByText('No groups yet.')).toBeTruthy();
  });
});
