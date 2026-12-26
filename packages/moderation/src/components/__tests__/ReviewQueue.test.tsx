import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { markDecided, ReviewQueue } from '../../native';

type Rpc = (name: string, args: Record<string, unknown>) => unknown;

function fakeClient(rpc: Rpc) {
  const fn = jest.fn(async (name: string, args: Record<string, unknown>) => rpc(name, args));
  return { client: { rpc: fn } as unknown as Client, rpc: fn };
}

const DAY = 24 * 3600;
const row = (id: string, wait: number, extra: Record<string, unknown> = {}) => ({
  case_id: id,
  subject_type: 'post',
  subject_id: `s-${id}`,
  opened_at: '2026-12-16T10:00:00Z',
  wait_seconds: wait,
  report_count: 2,
  reasons: ['spam', 'hate'],
  next_cursor: null,
  ...extra,
});

describe('ReviewQueue', () => {
  test('lists cases oldest first with their wait, marks the ones over 24 hours and counts them', async () => {
    const { client, rpc } = fakeClient(() =>
      ok([
        row('c1', 3 * DAY),
        row('c2', DAY + 60, { subject_type: 'message', report_count: 1, reasons: ['other'] }),
        row('c3', 5 * 3600),
        row('c4', 120, { subject_type: 'profile' }),
      ]),
    );
    const onOpenCase = jest.fn();
    const view = await render(<ReviewQueue client={client} onOpenCase={onOpenCase} />);
    expect(await screen.findByText('2 waiting more than 24 hours')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('list_queue', { scope_kind: 'global' });
    const rows = screen.getAllByTestId('queue-row');
    expect(rows).toHaveLength(4);
    expect(screen.getByText('Waiting 3 days')).toBeTruthy();
    expect(screen.getByText('Waiting 5 h')).toBeTruthy();
    expect(screen.getByText('Waiting 2 min')).toBeTruthy();
    expect(screen.getAllByText('Over 24 hours')).toHaveLength(2);
    expect(
      screen.getByLabelText('Message, Something else, Reports: 1, Waiting 1 day, Over 24 hours'),
    ).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(rows[2]!);
    expect(onOpenCase).toHaveBeenCalledWith('c3');
  });

  test('a case nobody reported says a check caught it, with no count of reports', async () => {
    const { client } = fakeClient(() => ok([row('c1', 120, { report_count: 0, reasons: [] })]));
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    expect(await screen.findByText('Caught by a check')).toBeTruthy();
    expect(screen.queryByText(/^Reports:/)).toBeNull();
    expect(screen.getByLabelText('Post, Caught by a check, Waiting 2 min')).toBeTruthy();
  });

  test('a decided case leaves the queue at once and the count follows', async () => {
    const { client } = fakeClient(() => ok([row('d1', 2 * DAY), row('d2', 3 * DAY)]));
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    expect(await screen.findByText('2 waiting more than 24 hours')).toBeTruthy();
    await act(async () => markDecided('d1'));
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    expect(screen.getByText('1 waiting more than 24 hours')).toBeTruthy();
  });

  test('a reload starts from the server again, forgetting what was marked decided', async () => {
    const { client } = fakeClient(() => ok([row('r1', 60)]));
    const view = await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    expect(await screen.findAllByTestId('queue-row')).toHaveLength(1);
    await act(async () => markDecided('r1'));
    expect(screen.queryAllByTestId('queue-row')).toHaveLength(0);
    const again = fakeClient(() => ok([row('r1', 60)])).client;
    await view.rerender(<ReviewQueue client={again} onOpenCase={jest.fn()} />);
    expect(await screen.findAllByTestId('queue-row')).toHaveLength(1);
  });

  test('shows more cases, and counts with a plus while older ones may be unseen', async () => {
    const { client } = fakeClient((_n, args) =>
      ok(args.cursor ? [row('m2', 2 * DAY)] : [row('m1', 3 * DAY, { next_cursor: 'k' })]),
    );
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    expect(await screen.findByText('1+ waiting more than 24 hours')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show more cases' }));
    await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(2));
    expect(screen.getByText('2 waiting more than 24 hours')).toBeTruthy();
  });

  test('more cases that fail to load say why, keep the list, and load on the next press', async () => {
    const pages = [ok([row('f1', 60, { next_cursor: 'k' })]), err('network'), ok([row('f2', 30)])];
    const { client } = fakeClient(() => pages.shift());
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more cases' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Show more cases' }));
    await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a member who is not a moderator or admin is told so, with nothing to retry', async () => {
    const { client } = fakeClient(() => err('forbidden'));
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    expect(await screen.findByText('Only moderators and admins can see this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  test('another failure offers a retry; an empty queue says so', async () => {
    const results = [err('network'), ok([])];
    const { client } = fakeClient(() => results.shift());
    await render(<ReviewQueue client={client} onOpenCase={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No reports are waiting.')).toBeTruthy();
    expect(screen.getByText('0 waiting more than 24 hours')).toBeTruthy();
  });
  test("a group's queue reads that group's cases, pages in it, and a refusal names its organizers", async () => {
    const { client, rpc } = fakeClient((_n, args) =>
      ok(args.cursor ? [row('g2', 60)] : [row('g1', 60, { next_cursor: 'k' })]),
    );
    const scope = { kind: 'group', id: 'grp' } as const;
    await render(<ReviewQueue client={client} scope={scope} onOpenCase={jest.fn()} />);
    expect(await screen.findAllByTestId('queue-row')).toHaveLength(1);
    expect(rpc).toHaveBeenCalledWith('list_queue', { scope_kind: 'group', scope_id: 'grp' });
    await fireEvent.press(screen.getByRole('button', { name: 'Show more cases' }));
    await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(2));
    expect(rpc).toHaveBeenCalledWith('list_queue', {
      scope_kind: 'group',
      scope_id: 'grp',
      cursor: 'k',
    });

    const refused = fakeClient(() => err('forbidden'));
    await render(<ReviewQueue client={refused.client} scope={scope} onOpenCase={jest.fn()} />);
    expect(await screen.findByText("Only this group's organizers can see this.")).toBeTruthy();
  });
});
