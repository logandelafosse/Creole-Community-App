import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Suggestions } from '@/gate/Suggestions';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

const base = {
  description: null,
  photo_media_id: null,
  visibility: null,
  join_policy: null,
  member_count: null,
  following: null,
  my_role: null,
  requested: null,
};

const ROWS = [
  { ...base, kind: 'actor', ref_id: 'p1', sort: 1, name: 'Sample Page', following: false },
  {
    ...base,
    kind: 'group',
    ref_id: 'g1',
    sort: 2,
    name: 'Open Room',
    visibility: 'public',
    join_policy: 'open',
    member_count: 3,
    requested: false,
  },
  {
    ...base,
    kind: 'group',
    ref_id: 'g2',
    sort: 3,
    name: 'Ask Room',
    visibility: 'private',
    join_policy: 'approval',
    member_count: 5,
    requested: false,
  },
  {
    ...base,
    kind: 'group',
    ref_id: 'g3',
    sort: 4,
    name: 'Waiting Room',
    visibility: 'public',
    join_policy: 'approval',
    member_count: 2,
    requested: true,
  },
];

// The same list with nothing followed, joined or requested yet.
const FRESH = ROWS.map((r) => ({ ...r, requested: r.requested === null ? null : false }));

type Handlers = Record<
  string,
  (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>
>;

function fakeClient(over: Handlers = {}) {
  const handlers: Handlers = {
    get_suggestions: () => ok(ROWS),
    follow: () => ok(null),
    join: (args) => ok(args.group === 'g1' ? 'joined' : 'requested'),
    finish_suggestions: () => ok(null),
    ...over,
  };
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) =>
    handlers[name] ? handlers[name](args) : err('not_found'),
  );
  return { client: { rpc } as unknown as Client, rpc };
}

const calls = (rpc: jest.Mock, name: string) => rpc.mock.calls.filter(([n]) => n === name);

async function show(client: Client, onDone = jest.fn()) {
  await render(<Suggestions client={client} onDone={onDone} />);
  await screen.findByText('Sample Page');
  return onDone;
}

describe('Suggestions step', () => {
  test('lists the suggested pages and groups in order, each with its one action', async () => {
    const { client } = fakeClient();
    await show(client);
    expect(screen.getByRole('header', { name: 'Suggestions' })).toBeTruthy();
    const names = screen.getAllByText(/Sample Page|Open Room|Ask Room|Waiting Room/);
    expect(names.map((n) => n.props.children)).toEqual([
      'Sample Page',
      'Open Room',
      'Ask Room',
      'Waiting Room',
    ]);
    expect(screen.getByRole('button', { name: 'Follow Sample Page' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join Open Room' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask to join Ask Room' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Requested' })).toBeDisabled();
    expectAccessible(screen.toJSON() as never);
  });

  test('a fresh list offers Skip for now', async () => {
    const { client } = fakeClient({ get_suggestions: () => ok(FRESH) });
    await show(client);
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  test('a list acted on in an earlier session offers Continue', async () => {
    const resumed = [
      { ...ROWS[0], following: true },
      { ...ROWS[1], my_role: 'member', member_count: 4 },
      ROWS[2],
      ROWS[3],
    ];
    const { client } = fakeClient({ get_suggestions: () => ok(resumed) });
    await show(client);
    expect(screen.getByRole('button', { name: 'Following' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Joined' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Requested' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
  });

  test('Follow follows the page once and shows Following', async () => {
    const { client, rpc } = fakeClient({ get_suggestions: () => ok(FRESH) });
    await show(client);
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Follow Sample Page' });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    expect(calls(rpc, 'follow')).toEqual([['follow', { actor: 'p1' }]]);
    expect(screen.getByRole('button', { name: 'Following' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });

  test('Join joins an open group, and Ask to join leaves a request', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Join Open Room' })));
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Ask to join Ask Room' })),
    );
    expect(calls(rpc, 'join')).toEqual([
      ['join', { group: 'g1' }],
      ['join', { group: 'g2' }],
    ]);
    expect(screen.getByRole('button', { name: 'Joined' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Requested' })).toHaveLength(2);
  });

  test('a refused tap says why and can be tried again', async () => {
    let answer: Result<unknown> = err('network');
    const { client, rpc } = fakeClient({ follow: () => answer });
    await show(client);
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Follow Sample Page' })),
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    answer = ok(null);
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Follow Sample Page' })),
    );
    expect(calls(rpc, 'follow')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('finishing waits while a tap is on its way', async () => {
    let answer: (r: Result<unknown>) => void = () => {};
    const { client, rpc } = fakeClient({
      get_suggestions: () => ok(FRESH),
      follow: () => new Promise((resolve) => (answer = resolve)),
    });
    const onDone = await show(client);
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Follow Sample Page' })),
    );
    const finish = screen.getByTestId('suggestions-finish');
    expect(finish).toBeDisabled();
    await act(async () => fireEvent.press(finish));
    expect(calls(rpc, 'finish_suggestions')).toHaveLength(0);
    await act(async () => answer(ok(null)));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Continue' })));
    expect(calls(rpc, 'finish_suggestions')).toHaveLength(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('Skip finishes the step with nothing followed, once', async () => {
    const { client, rpc } = fakeClient({ get_suggestions: () => ok(FRESH) });
    const onDone = await show(client);
    const skip = screen.getByRole('button', { name: 'Skip for now' });
    await act(async () => {
      fireEvent.press(skip);
      fireEvent.press(skip);
    });
    expect(calls(rpc, 'finish_suggestions')).toHaveLength(1);
    expect(calls(rpc, 'follow')).toHaveLength(0);
    expect(calls(rpc, 'join')).toHaveLength(0);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('a step that cannot be finished says why and stays', async () => {
    const { client } = fakeClient({
      get_suggestions: () => ok(FRESH),
      finish_suggestions: () => err('network'),
    });
    const onDone = await show(client);
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Skip for now' })));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  test('with no suggestions the step still finishes with Continue', async () => {
    const { client, rpc } = fakeClient({ get_suggestions: () => ok([]) });
    const onDone = jest.fn();
    await render(<Suggestions client={client} onDone={onDone} />);
    expect(await screen.findByText(/no suggestions right now/)).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Continue' })));
    expect(calls(rpc, 'finish_suggestions')).toHaveLength(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('a list that fails to load can be tried again, and the step can still finish', async () => {
    let answer: Result<unknown> = err('network');
    const { client, rpc } = fakeClient({ get_suggestions: () => answer });
    const onDone = jest.fn();
    await render(<Suggestions client={client} onDone={onDone} />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    answer = ok(ROWS);
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Try again' })));
    expect(await screen.findByText('Sample Page')).toBeTruthy();
    expect(calls(rpc, 'get_suggestions')).toHaveLength(2);
  });
});
