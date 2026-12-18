import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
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
          ? [row(1, { action: 'grant_moderator', note: null, subject_type: 'profile' })]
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
