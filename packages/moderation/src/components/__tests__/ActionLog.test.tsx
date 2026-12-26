import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import { ActionLog } from '../../native';

type Handlers = Record<string, (args: Record<string, unknown>) => Result<unknown>>;

function fakeClient(handlers: Handlers) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    const handler = handlers[name];
    return handler ? handler(args) : err('not_found');
  });
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: number, over: Record<string, unknown> = {}) => ({
  action_id: id,
  action: 'hide',
  scope_kind: 'global',
  scope_id: null,
  subject_type: 'post',
  subject_id: 'p1',
  subject_account_id: 'a3',
  subject_name: 'Bea',
  by_account_id: 'a2',
  by_name: 'Mo',
  case_id: null,
  note: `note ${id}`,
  created_at: '2026-12-18T15:00:00Z',
  next_cursor: null,
  ...over,
});

const staff = [{ account_id: 'a2', actor_id: 'm2', name: 'Mo', roles: ['moderator'] }];

test('shows each action with its note, and pages on', async () => {
  const { client, rpc } = fakeClient({
    list_staff: () => ok(staff),
    list_actions: (args) =>
      ok(
        args.cursor
          ? [
              row(1, {
                action: 'grant_moderator',
                note: null,
                subject_type: 'profile',
                by_account_id: null,
                by_name: null,
              }),
            ]
          : [row(3), row(2, { action: 'something_new', next_cursor: '2' })],
      ),
  });
  const view = await render(<ActionLog client={client} />);
  expect(await screen.findByText('Note: note 3')).toBeTruthy();
  expect(screen.getByText('Other action')).toBeTruthy();
  expect(screen.getAllByText('About Bea')).toHaveLength(2);
  expect(screen.getAllByText(/^By Mo on /)).toHaveLength(2);
  expect(rpc).toHaveBeenCalledWith('list_actions', { filter: {} });
  expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
  expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

  await fireEvent.press(screen.getByRole('button', { name: 'Show more actions' }));
  expect(rpc).toHaveBeenCalledWith('list_actions', { filter: {}, cursor: '2' });
  expect(await screen.findByText('Made a moderator')).toBeTruthy();
  expect(screen.getByText('No note')).toBeTruthy();
  expect(screen.getAllByText(/^By the system on /)).toHaveLength(1);
  expect(screen.getAllByTestId('action-row')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Show more actions' })).toBeNull();
});

test('filters by place, by moderator and by the member it was about', async () => {
  const { client, rpc } = fakeClient({
    list_staff: (args) =>
      ok(args.search ? [{ account_id: 'a3', actor_id: 'm3', name: 'Bea', roles: [] }] : staff),
    list_actions: () => ok([]),
  });
  await render(<ActionLog client={client} />);
  expect(await screen.findByText('No actions match.')).toBeTruthy();

  await fireEvent.press(screen.getByRole('radio', { name: 'In groups' }));
  await fireEvent.press(await screen.findByRole('radio', { name: 'Mo' }));
  await fireEvent.changeText(screen.getByLabelText('Find a member by name'), 'bea');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'About Bea' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenLastCalledWith('list_actions', {
      filter: { scope_kind: 'group', by_account: 'a2', subject_account: 'a3' },
    }),
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Show actions about anyone' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenLastCalledWith('list_actions', {
      filter: { scope_kind: 'group', by_account: 'a2' },
    }),
  );
});

test('shows a refusal with a way to retry', async () => {
  const { client } = fakeClient({ list_staff: () => ok([]), list_actions: () => err('forbidden') });
  await render(<ActionLog client={client} />);
  expect(await screen.findByText("You can't do that.")).toBeTruthy();
});

test('drops a page that comes back after the filters changed', async () => {
  let release: (rows: unknown[]) => void = () => {};
  const { client } = fakeClient({
    list_staff: () => ok(staff),
    list_actions: (args) => {
      if (args.cursor) return new Promise((done) => (release = (rows) => done(ok(rows)))) as never;
      const f = args.filter as Record<string, unknown>;
      return ok(f.scope_kind ? [row(9, { note: 'in a group' })] : [row(3, { next_cursor: '3' })]);
    },
  });
  await render(<ActionLog client={client} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Show more actions' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'In groups' }));
  expect(await screen.findByText('Note: in a group')).toBeTruthy();
  await act(async () => release([row(2, { note: 'late page' })]));
  expect(screen.queryByText('Note: late page')).toBeNull();
  expect(screen.getAllByTestId('action-row')).toHaveLength(1);
  expect(screen.queryByLabelText('Loading')).toBeNull();
});

test('says why a member search failed', async () => {
  const { client } = fakeClient({
    list_staff: (args) => (args.search ? err('forbidden') : ok(staff)),
    list_actions: () => ok([]),
  });
  await render(<ActionLog client={client} />);
  await fireEvent.changeText(await screen.findByLabelText('Find a member by name'), 'bea');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByText("You can't do that.")).toBeTruthy();
  expect(screen.queryByText('No member has that name.')).toBeNull();
});

describe('taking an action back', () => {
  // The question opens in a sheet, which the portal host draws.
  const Log = ({ client }: { client: Client }) => (
    <>
      <ActionLog client={client} />
      <PortalHost />
    </>
  );
  const suspended = row(5, {
    action: 'suspend',
    undo: 'end_suspension',
    suspended_until: '2027-03-01T18:00:00Z',
  });
  const approved = row(4, {
    action: 'approve_claim',
    subject_type: 'profile',
    subject_account_id: null,
    subject_name: 'Porch Radio',
    undo: 'remove_manager',
    suspended_until: null,
  });
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

  function log(undoAction: () => Result<unknown> | Promise<Result<unknown>>) {
    let rows = [suspended, approved, row(3)];
    const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_staff') return ok([]);
      if (name === 'list_actions') return ok(rows);
      const res = await undoAction();
      if (res.ok)
        rows = rows.map((r) => (r.action_id === args.action_id ? { ...r, undo: null } : r));
      return res;
    });
    return { client: { rpc } as unknown as Client, rpc };
  }

  test('is offered only where the server says, and asks first', async () => {
    const { client, rpc } = log(() => ok(true));
    const view = await render(<Log client={client} />);
    expect(await screen.findByText(/^Suspended until March 1, 2027/)).toBeTruthy();
    expect(screen.getAllByTestId('action-row')).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /^(End|Remove) the/ })).toHaveLength(2);
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await press('End the suspension of Bea');
    expect(screen.getByText('End the suspension of Bea?')).toBeTruthy();
    expect(screen.getByTestId('undo-confirm').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press('Cancel');
    expect(screen.queryByTestId('undo-confirm')).toBeNull();
    expect(rpc).not.toHaveBeenCalledWith('undo_action', expect.anything());
  });

  test('sends the note, says it is done and reads the log again', async () => {
    const { client, rpc } = log(() => ok(true));
    await render(<Log client={client} />);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Remove the manager of Porch Radio' }),
    );
    await fireEvent.changeText(screen.getByTestId('undo-note'), ' Not their page ');
    await press('Remove the manager');
    expect(rpc).toHaveBeenCalledWith('undo_action', { action_id: 4, note: 'Not their page' });
    expect(await screen.findByText('The page has no manager now.')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Remove the manager of Porch Radio' }),
      ).toBeNull(),
    );
    expect(screen.queryByTestId('undo-confirm')).toBeNull();
    expect(screen.getByRole('button', { name: 'End the suspension of Bea' })).toBeTruthy();
  });

  test.each([
    ['End the suspension of Bea', 'End the suspension', 'The suspension has ended.'],
    ['Remove the manager of Porch Radio', 'Remove the manager', 'The page has no manager now.'],
  ])('%s: when it no longer held, says so and reads the log again', async (ask, confirm, done) => {
    const { client, rpc } = log(() => ok(false));
    await render(<Log client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: ask }));
    await fireEvent.changeText(screen.getByTestId('undo-note'), 'Too long');
    const reads = () => rpc.mock.calls.filter(([name]) => name === 'list_actions').length;
    const before = reads();
    await press(confirm);
    expect(await screen.findByText(/^Nothing changed\./)).toBeTruthy();
    expect(screen.queryByText(done)).toBeNull();
    expect(screen.queryByTestId('undo-confirm')).toBeNull();
    expect(reads()).toBe(before + 1);
    await waitFor(() => expect(screen.queryByRole('button', { name: ask })).toBeNull());
  });

  test('a refusal stays on the sheet with the note, ready to try again', async () => {
    let answer: Result<unknown> = err('network');
    const { client } = log(() => answer);
    await render(<Log client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'End the suspension of Bea' }));
    await fireEvent.changeText(screen.getByTestId('undo-note'), 'Too long');
    await press('End the suspension');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('undo-note').props.value).toBe('Too long');
    answer = ok(true);
    await press('End the suspension');
    expect(await screen.findByText('The suspension has ended.')).toBeTruthy();
  });

  test('an answer after the sheet closed leaves the next question open', async () => {
    const slow = deferred<Result<unknown>>();
    const { client } = log(() => slow.promise);
    await render(<Log client={client} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'End the suspension of Bea' }));
    await fireEvent.changeText(screen.getByTestId('undo-note'), 'Too long');
    await press('End the suspension');
    await press('Cancel');
    await press('Remove the manager of Porch Radio');
    await act(async () => slow.resolve(ok(true)));
    expect(screen.getByText('Remove the manager of Porch Radio?')).toBeTruthy();
    expect(screen.getByText('The suspension has ended.')).toBeTruthy();
  });
});
