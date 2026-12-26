import { err, ok, type Client, type Result } from '@kv/kernel';
import { setUiLanguage } from '@kv/localization';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { NotificationList } from '../../native';

const NOW = new Date('2026-12-18T12:00:00Z');

const row = (n: number, over: Record<string, unknown> = {}) => ({
  notification_id: `n${n}`,
  type: 'reply',
  params: { post_id: `p${n}`, comment_id: `c${n}` },
  actor_id: 'a1',
  subject_type: 'post',
  subject_id: `p${n}`,
  seen_at: '2026-12-18T11:00:00Z',
  created_at: '2026-12-18T11:55:00Z',
  ...over,
});

const SAMPLE = [
  row(4, {
    type: 'new_message',
    params: { conversation_id: 'v1', message_id: 'm1' },
    subject_type: 'conversation',
    subject_id: 'v1',
    seen_at: null,
  }),
  row(3, { seen_at: null }),
  row(2, { type: 'new_follower', actor_id: 'a2', params: {}, subject_type: 'actor' }),
  row(1, {
    type: 'join_request',
    actor_id: 'a3',
    params: { group_id: 'g1', request_id: 'r1' },
    subject_type: 'group',
    subject_id: 'g1',
  }),
];

type Handler = (args: Record<string, unknown>) => Result<unknown>;

function fakeClient(handlers: Record<string, Handler>) {
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return handlers[name]?.(args) ?? ok(undefined);
  });
  const names: Record<string, string> = { a1: 'Ada Broussard', a2: 'Remy Guidry' };
  const view = async (_name: string, query: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = { in: (_c: string, v: string[]) => ((ids = v), q) };
    query(q);
    return ok(
      ids
        .filter((id) => names[id])
        .map((id) => ({ actor_id: id, kind: 'member', name: names[id] })),
    );
  };
  return { client: { rpc, view } as unknown as Client, calls };
}

const rows = () => screen.getAllByTestId('notification-row');
/** Lets the list render past its first window, as a scroll to the end would. */
async function scrollToEnd() {
  const list = screen.getByTestId('notification-list');
  await fireEvent(list, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } },
  });
  await fireEvent(list, 'contentSizeChange', 390, 2100);
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y: 2000 },
      contentSize: { width: 390, height: 2100 },
      layoutMeasurement: { width: 390, height: 800 },
    },
  });
}
const seenCalls = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([name]) => name === 'mark_seen');

describe('NotificationList', () => {
  test('shows each type as a sentence with its time, and marks the unseen ones', async () => {
    const { client } = fakeClient({ list_notifications: () => ok(SAMPLE) });
    const view = await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getByText('Ada Broussard sent you a message')).toBeTruthy();
    expect(screen.getByText('Ada Broussard commented on your post')).toBeTruthy();
    expect(screen.getByText('Remy Guidry started following you')).toBeTruthy();
    // A hidden or unnamed actor is "Someone".
    expect(screen.getByText('Someone asked to join a group you organize')).toBeTruthy();
    // Each row is one element: sentence, time, and New when unseen.
    expect(rows().map((r) => r.props.accessibilityLabel)).toEqual([
      'Ada Broussard sent you a message, 5 min ago, New',
      'Ada Broussard commented on your post, 5 min ago, New',
      'Remy Guidry started following you, 5 min ago',
      'Someone asked to join a group you organize, 5 min ago',
    ]);
    expect(screen.getAllByText('New')).toHaveLength(2);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('a claim shows its page, and a decided claim whether it was approved', async () => {
    const claim = (n: number, type: string, result?: string) =>
      row(n, {
        type,
        actor_id: 'a2',
        params: { claim_id: `c${n}`, page_id: 'a2', ...(result ? { result } : {}) },
        subject_type: 'claim',
        subject_id: `c${n}`,
      });
    const { client } = fakeClient({
      list_notifications: () =>
        ok([
          claim(3, 'claim_decided', 'approved'),
          claim(2, 'claim_decided', 'rejected'),
          claim(1, 'claim_submitted'),
        ]),
    });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    expect(await screen.findByText('Your claim for Remy Guidry was approved')).toBeTruthy();
    expect(screen.getByText('Your claim for Remy Guidry was not approved')).toBeTruthy();
    expect(screen.getByText('Someone claimed Remy Guidry. Review the claim.')).toBeTruthy();
  });

  test('an event notice (K85) reads as a sentence and opens its event', async () => {
    const event = (n: number, type: string) =>
      row(n, { type, params: { event_id: `e${n}` }, subject_type: 'event', subject_id: `e${n}` });
    const { client } = fakeClient({
      list_notifications: () =>
        ok([event(3, 'event_changed'), event(2, 'event_cancelled'), event(1, 'event_reminder')]),
    });
    const opened = jest.fn();
    await render(<NotificationList client={client} onOpen={opened} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByText("Ada Broussard changed an event you're going to")).toBeTruthy();
    expect(screen.getByText("Ada Broussard cancelled an event you're going to")).toBeTruthy();
    expect(screen.getByText("An event you're going to starts soon")).toBeTruthy();
    fireEvent.press(rows()[1]!);
    expect(opened).toHaveBeenCalledWith({ kind: 'event', id: 'e2' });
  });

  test('a decision about me reads as a sentence that names nobody', async () => {
    const own = (n: number, type: string, subject: string, result?: string) =>
      row(n, {
        type,
        actor_id: null,
        params: result ? { group_id: 'g1', result } : {},
        subject_type: subject,
        subject_id: `s${n}`,
      });
    const { client } = fakeClient({
      list_notifications: () =>
        ok([
          own(5, 'warning', 'sanction'),
          own(4, 'content_hidden', 'post'),
          own(3, 'content_hidden', 'comment'),
          own(2, 'join_answer', 'group', 'approved'),
          own(1, 'join_answer', 'group', 'declined'),
        ]),
    });
    const opened = jest.fn();
    await render(<NotificationList client={client} onOpen={opened} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((r) => r.props.accessibilityLabel.replace(/, 5 min ago.*/, ''))).toEqual([
      'The moderators sent you a warning. Please read the community rules again.',
      'Your post was hidden. The community rules say what fits here.',
      'Your comment was hidden. The community rules say what fits here.',
      'Your request to join a group was accepted',
      "Your request to join a group wasn't accepted this time",
    ]);
    await fireEvent.press(rows()[0]!);
    await fireEvent.press(rows()[3]!);
    expect(opened.mock.calls).toEqual([
      [{ kind: 'rules', id: 's5' }],
      [{ kind: 'answered_group', id: 'g1' }],
    ]);
  });

  test('opening the list marks what it shows seen, once', async () => {
    const { client, calls } = fakeClient({ list_notifications: () => ok(SAMPLE) });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(seenCalls(calls)).toEqual([['mark_seen', { up_to: 'n4' }]]));
    // The markers stay for this visit, so the member sees what was new.
    expect(screen.getAllByText('New')).toHaveLength(2);
  });

  test('nothing is marked when every item was already seen', async () => {
    const { client, calls } = fakeClient({ list_notifications: () => ok([row(1)]) });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(seenCalls(calls)).toEqual([]);
  });

  test('marks from the newest row the server sent, even one of a type not shown', async () => {
    const rowsIn = [row(9, { type: 'future_type', seen_at: null }), row(1)];
    const { client, calls } = fakeClient({ list_notifications: () => ok(rowsIn) });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(seenCalls(calls)).toEqual([['mark_seen', { up_to: 'n9' }]]));
    expect(rows()).toHaveLength(1);
  });

  test('rows marked seen by this visit stay New on later pages', async () => {
    let marked: string | null = null;
    const page = (from: number) =>
      Array.from({ length: 20 }, (_, i) =>
        row(from - i, {
          seen_at: marked,
          created_at: new Date(NOW.getTime() - (61 - from + i) * 60_000).toISOString(),
        }),
      );
    const { client } = fakeClient({
      list_notifications: (args) =>
        args.cursor_at
          ? ok([...page(40).slice(0, 2), row(1, { seen_at: '2000-01-01T00:00:00Z' })])
          : ok(page(60)),
      mark_seen: () => ((marked = new Date().toISOString()), ok(null)),
    });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(marked).not.toBeNull());
    await act(() => screen.getByTestId('notification-list').props.onEndReached());
    await scrollToEnd();
    await waitFor(() => expect(rows()).toHaveLength(23));
    expect(
      rows()
        .slice(20)
        .map((r) => r.props.accessibilityLabel.endsWith(', New')),
    ).toEqual([true, true, false]);
  });

  test('a page with nothing to show but more after it loads the next by itself', async () => {
    const unknown = Array.from({ length: 20 }, (_, i) => row(40 - i, { type: 'future_type' }));
    const { client } = fakeClient({
      list_notifications: (args) => ok(args.cursor_at ? [row(1)] : unknown),
    });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  test('a page that arrives after the client changed is dropped', async () => {
    const full = Array.from({ length: 20 }, (_, i) => row(40 - i));
    let finish: (r: Result<unknown>) => void = () => {};
    const { client } = fakeClient({
      list_notifications: (args) =>
        (args.cursor_at
          ? new Promise<Result<unknown>>((r) => (finish = r))
          : ok(full)) as Result<unknown>,
    });
    const view = await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(20));
    await act(async () => void screen.getByTestId('notification-list').props.onEndReached());
    const other = fakeClient({ list_notifications: () => ok([row(1)]) }).client;
    await view.rerender(<NotificationList client={other} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(async () => finish(ok([row(2)])));
    expect(rows()).toHaveLength(1);
  });

  test('in French the sentences show in English with the unchecked marker', async () => {
    setUiLanguage('fr');
    try {
      const { client } = fakeClient({ list_notifications: () => ok(SAMPLE) });
      await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
      await waitFor(() => expect(rows()).toHaveLength(4));
      expect(screen.getByText('Ada Broussard sent you a message', { exact: false })).toBeTruthy();
      expect(rows()[0]?.props.accessibilityLabel).toMatch(/^Ada Broussard sent you a message\. /);
      expect(
        screen.getAllByTestId('term-marker', { includeHiddenElements: true }).length,
      ).toBeGreaterThanOrEqual(4);
    } finally {
      await act(() => setUiLanguage('en'));
    }
  });

  test('a tap opens the subject of each type', async () => {
    const { client } = fakeClient({ list_notifications: () => ok(SAMPLE) });
    const onOpen = jest.fn();
    await render(<NotificationList client={client} onOpen={onOpen} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(4));
    for (const r of rows()) await fireEvent.press(r);
    expect(onOpen.mock.calls.map((c) => c[0])).toEqual([
      { kind: 'conversation', id: 'v1' },
      { kind: 'post', id: 'p3' },
      { kind: 'actor', id: 'a2' },
      { kind: 'group', id: 'g1' },
    ]);
  });

  test('loads the next page at the end, and shows an error row with Try again', async () => {
    const page = Array.from({ length: 20 }, (_, i) =>
      row(40 - i, {
        created_at: `2026-12-18T11:${String(30 + (20 - i)).padStart(2, '0')}:00.000Z`,
      }),
    );
    let offline = true;
    const { client, calls } = fakeClient({
      list_notifications: (args) =>
        !args.cursor_at ? ok(page) : offline ? err('network') : ok([row(1)]),
    });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    await waitFor(() => expect(rows()).toHaveLength(20));
    await act(() => screen.getByTestId('notification-list').props.onEndReached());
    expect(calls.at(-1)).toEqual([
      'list_notifications',
      { cursor_at: '2026-12-18T11:31:00.000Z', cursor_id: 'n21' },
    ]);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(rows()).toHaveLength(20);
    offline = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(calls.at(-1)).toEqual([
      'list_notifications',
      { cursor_at: '2026-12-18T11:31:00.000Z', cursor_id: 'n21' },
    ]);
    // The list grew by the short page, which is the end: reaching it again asks for nothing.
    await scrollToEnd();
    await waitFor(() => expect(rows()).toHaveLength(21));
    const asked = calls.length;
    await act(() => screen.getByTestId('notification-list').props.onEndReached());
    expect(calls).toHaveLength(asked);
  });

  test('an empty list says what will show there', async () => {
    const { client } = fakeClient({ list_notifications: () => ok([]) });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
  });

  test('a failed read shows the error with Try again', async () => {
    let fail = true;
    const { client } = fakeClient({
      list_notifications: () => (fail ? err('network') : ok([row(1)])),
    });
    await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
    expect(
      await screen.findByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  test('without a client it says sign-in is not set up', async () => {
    await render(<NotificationList client={null} onOpen={jest.fn()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});

test('leaves out what someone just blocked or muted did, but not a page claim', async () => {
  const { client } = fakeClient({
    list_notifications: () =>
      ok([
        ...SAMPLE,
        row(0, { type: 'claim_submitted', actor_id: 'a1', params: { claim_id: 'k1' } }),
      ]),
  });
  const view = await render(<NotificationList client={client} onOpen={jest.fn()} now={NOW} />);
  await waitFor(() => expect(rows()).toHaveLength(5));
  await view.rerender(
    <NotificationList client={client} onOpen={jest.fn()} now={NOW} hidden={new Set(['a1'])} />,
  );
  // Ada's message and comment go; Remy, the request and the claim stay.
  expect(rows()).toHaveLength(3);
  expect(screen.queryByText('Ada Broussard sent you a message')).toBeNull();
  expect(screen.getByText('Remy Guidry started following you')).toBeTruthy();
});
