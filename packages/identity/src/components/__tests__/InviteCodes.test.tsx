import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Platform, Share } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import { watchGate } from '../../../../../tools/jest/watchGate';
import { InviteCodes } from '../../native';

type Answer = Result<unknown> | Promise<Result<unknown>>;
type Handlers = Record<string, (args: Record<string, unknown>) => Answer>;

function fakeClient(handlers: Handlers) {
  const all: Handlers = {
    get_invite_default_days: () => ok(14),
    list_invite_codes: () => ok([]),
    ...handlers,
  };
  const rpc = jest.fn(
    async (name: string, args: Record<string, unknown>) => all[name]?.(args) ?? err('not_found'),
  );
  const calls = (name: string) =>
    rpc.mock.calls.filter(([called]) => called === name).map(([, args]) => args);
  return { client: { rpc } as unknown as Client, rpc, calls };
}

const codeRow = (id: number, over: Record<string, unknown> = {}) => ({
  code_id: id,
  max_uses: 3,
  uses: 1,
  expires_at: null,
  created_at: '2026-12-01T18:00:00Z',
  cancelled_at: null,
  ...over,
});

const person = (id: string, name: string | null, access_state = 'active') => ({
  account_id: id,
  name,
  access_state,
  used_at: '2026-12-02T18:00:00Z',
});

const press = async (name: string) => fireEvent.press(await screen.findByRole('button', { name }));

/** Two presses that land before the screen draws again. */
async function doubleTap(button: { props: Record<string, unknown> }) {
  const onClick = button.props.onClick as (event: unknown) => void;
  await act(async () => {
    onClick({ nativeEvent: {} });
    onClick({ nativeEvent: {} });
  });
}

afterEach(() => jest.restoreAllMocks());

describe('a new batch', () => {
  /** Makes AAAAA-00001, then AAAAA-00002, and so on. */
  function maker() {
    let made = 0;
    return () => ok([`AAAAA-0000${++made}`]);
  }
  const QUESTION =
    "Have you shared or copied the new codes below? New ones take their place, and they can't be shown again.";
  const HIDE_QUESTION =
    "Have you shared or copied these codes? Once hidden, they can't be shown again.";

  test('expires after the days the server gives, unless the admin changes or clears them', async () => {
    const { client, calls } = fakeClient({ create_invite_codes: maker() });
    jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await render(<InviteCodes client={client} />);
    const days = screen.getByLabelText('Days until they expire (leave empty for never)');
    await waitFor(() => expect(days.props.value).toBe('14'));

    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    const expiry = Date.parse(String(calls('create_invite_codes')[0]?.expires_at));
    const inDays = (expiry - Date.now()) / 86_400_000;
    expect(inDays).toBeGreaterThan(13.9);
    expect(inDays).toBeLessThanOrEqual(14);

    await press('Share codes');
    await fireEvent.changeText(days, '');
    await press('Make codes');
    await screen.findByText('AAAAA-00002');
    expect(calls('create_invite_codes')[1]).toEqual({ count: 1, max_uses: 1 });
    // The list was read again meanwhile: the cleared field stays cleared.
    expect(days.props.value).toBe('');
  });

  test('waits for the default expiry, and says so when it cannot be read', async () => {
    let fails = true;
    const { client, calls } = fakeClient({
      get_invite_default_days: () => (fails ? err('network') : ok(7)),
      create_invite_codes: maker(),
    });
    await render(<InviteCodes client={client} />);
    expect(screen.getByRole('button', { name: 'Make codes' })).toBeDisabled();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(calls('create_invite_codes')).toHaveLength(0);
    fails = false;
    await fireEvent.press(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    expect(screen.getByDisplayValue('7')).toBeTruthy();
  });

  test('a double tap makes one batch', async () => {
    const made = deferred<Result<unknown>>();
    const { client, calls } = fakeClient({ create_invite_codes: () => made.promise });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await doubleTap(screen.getByRole('button', { name: 'Make codes' }));
    await act(() => made.resolve(ok(['AAAAA-00001'])));
    expect(await screen.findByText('AAAAA-00001')).toBeTruthy();
    expect(calls('create_invite_codes')).toHaveLength(1);
  });

  test('a second batch asks before it replaces codes not shared yet', async () => {
    const { client, calls } = fakeClient({ create_invite_codes: maker() });
    const view = await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');

    await press('Make codes');
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);
    await press('Keep these');
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.getByText('AAAAA-00001')).toBeTruthy();
    expect(calls('create_invite_codes')).toHaveLength(1);

    await press('Make codes');
    await doubleTap(screen.getByRole('button', { name: 'Yes, make more' }));
    expect(await screen.findByText('AAAAA-00002')).toBeTruthy();
    expect(screen.queryByText('AAAAA-00001')).toBeNull();
    expect(calls('create_invite_codes')).toHaveLength(2);
  });

  test('sharing the codes answers the question; dismissing the share sheet does not', async () => {
    const { client, calls } = fakeClient({ create_invite_codes: maker() });
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'dismissedAction', activityType: undefined });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    await press('Share codes');
    await press('Make codes');
    expect(screen.getByText(QUESTION)).toBeTruthy();

    share.mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await press('Share codes');
    await waitFor(() => expect(screen.queryByText(QUESTION)).toBeNull());
    await press('Make codes');
    expect(await screen.findByText('AAAAA-00002')).toBeTruthy();
    expect(calls('create_invite_codes')).toHaveLength(2);
    // The second batch has not been shared.
    await press('Make codes');
    expect(screen.getByText(QUESTION)).toBeTruthy();
  });

  test('on Android, opening the share sheet does not answer the question', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const { client, calls } = fakeClient({ create_invite_codes: maker() });
    // Android answers "shared" as soon as the sheet opens.
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    await press('Share codes');
    expect(share).toHaveBeenCalledWith({ message: 'AAAAA-00001' });
    await press('Make codes');
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(screen.getByText('AAAAA-00001')).toBeTruthy();
    expect(calls('create_invite_codes')).toHaveLength(1);
  });

  test('hiding the codes asks first when they were not shared', async () => {
    const { client } = fakeClient({ create_invite_codes: maker() });
    const view = await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');

    await press('Hide the new codes');
    expect(screen.getByText(HIDE_QUESTION)).toBeTruthy();
    expect(screen.getByText('AAAAA-00001')).toBeTruthy();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);
    // One question at a time.
    await press('Make codes');
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(screen.queryByText(HIDE_QUESTION)).toBeNull();

    await press('Hide the new codes');
    expect(screen.queryByText(QUESTION)).toBeNull();
    await press('Keep these');
    expect(screen.queryByText(HIDE_QUESTION)).toBeNull();
    expect(screen.getByText('AAAAA-00001')).toBeTruthy();

    await press('Hide the new codes');
    await press('Yes, hide them');
    expect(screen.queryByText('AAAAA-00001')).toBeNull();
  });

  test('shared codes are hidden without a question', async () => {
    const { client } = fakeClient({ create_invite_codes: maker() });
    jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    await press('Share codes');
    await press('Hide the new codes');
    expect(screen.queryByText(HIDE_QUESTION)).toBeNull();
    expect(screen.queryByText('AAAAA-00001')).toBeNull();
  });

  test('a question about hiding the old codes ends when new ones arrive', async () => {
    const second = deferred<Result<unknown>>();
    let made = 0;
    const { client } = fakeClient({
      create_invite_codes: () => (++made === 1 ? ok(['AAAAA-00001']) : second.promise),
    });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    await press('Make codes');
    await press('Yes, make more');
    await press('Hide the new codes');
    await act(() => second.resolve(ok(['AAAAA-00002'])));
    expect(await screen.findByText('AAAAA-00002')).toBeTruthy();
    expect(screen.queryByText(HIDE_QUESTION)).toBeNull();
  });

  test('a lost answer says the codes may exist, and lists them to cancel', async () => {
    let made = false;
    const { client } = fakeClient({
      list_invite_codes: () => ok(made ? [codeRow(5, { uses: 0 })] : []),
      create_invite_codes: () => {
        made = true;
        return err('network');
      },
    });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    expect(
      await screen.findByText(
        'New codes may have been made without reaching your phone. If the list below shows codes you never saw, cancel them and make others.',
      ),
    ).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Cancel code 5' })).toBeTruthy();
  });

  test('a refusal is only a refusal', async () => {
    const { client } = fakeClient({ create_invite_codes: () => err('forbidden') });
    await render(<InviteCodes client={client} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make codes' })).toBeEnabled());
    await press('Make codes');
    expect(await screen.findByText("You can't do that.")).toBeTruthy();
    expect(screen.queryByText(/may have been made/)).toBeNull();
  });
});

describe('cancelling a code', () => {
  test('asks first, sends once, and the row says when it was cancelled', async () => {
    const sent = deferred<Result<unknown>>();
    const { client, calls } = fakeClient({
      list_invite_codes: () => ok([codeRow(4), codeRow(3)]),
      cancel_invite_code: () => sent.promise,
    });
    const view = await render(<InviteCodes client={client} />);
    await press('Cancel code 4');
    expect(
      screen.getByText(
        'Cancel code 4? Nobody else can join with it. People who already joined stay.',
      ),
    ).toBeTruthy();
    expect(calls('cancel_invite_code')).toHaveLength(0);
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await press('Keep the code');
    expect(calls('cancel_invite_code')).toHaveLength(0);
    await press('Cancel code 4');
    await doubleTap(screen.getByRole('button', { name: 'Yes, cancel it' }));
    await act(() => sent.resolve(ok(true)));
    expect(await screen.findByText(/^Cancelled /)).toBeTruthy();
    expect(calls('cancel_invite_code')).toEqual([{ code_id: 4 }]);
    expect(screen.queryByRole('button', { name: 'Cancel code 4' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel code 3' })).toBeTruthy();
  });

  test('is offered only for a code that can still be used', async () => {
    const { client } = fakeClient({
      list_invite_codes: () =>
        ok([
          codeRow(4, { cancelled_at: '2026-12-03T18:00:00Z', expires_at: '2099-01-01T00:00:00Z' }),
          codeRow(3, { uses: 3 }),
          codeRow(2, { expires_at: '2026-12-02T18:00:00Z' }),
        ]),
    });
    await render(<InviteCodes client={client} />);
    expect(await screen.findByText('Cancelled December 3, 2026')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Cancel code/ })).toHaveLength(0);
  });

  test('a list read before the cancel does not bring the code back', async () => {
    const late = deferred<Result<unknown>>();
    let reads = 0;
    const { client } = fakeClient({
      list_invite_codes: () => (++reads === 1 ? ok([codeRow(4)]) : late.promise),
      create_invite_codes: () => ok(['AAAAA-00001']),
      cancel_invite_code: () => ok(true),
    });
    await render(<InviteCodes client={client} />);
    await screen.findByRole('button', { name: 'Cancel code 4' });
    await press('Make codes');
    await screen.findByText('AAAAA-00001');
    await press('Cancel code 4');
    await press('Yes, cancel it');
    await screen.findByText(/^Cancelled /);
    await act(() => late.resolve(ok([codeRow(5), codeRow(4)])));
    expect(await screen.findByRole('button', { name: 'Cancel code 5' })).toBeTruthy();
    expect(screen.getByText(/^Cancelled /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel code 4' })).toBeNull();
  });

  test('says when there was nothing to cancel, and reads the list again', async () => {
    let used = 0;
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4, { max_uses: 1, uses: used })]),
      cancel_invite_code: () => {
        used = 1;
        return ok(false);
      },
    });
    await render(<InviteCodes client={client} />);
    await press('Cancel code 4');
    await press('Yes, cancel it');
    expect(
      await screen.findByText(
        'Nothing to cancel: this code was already used up, expired or cancelled.',
      ),
    ).toBeTruthy();
    expect(await screen.findByText('Used 1 of 1 times')).toBeTruthy();
  });

  test('a failed cancel says why and can be tried again', async () => {
    let fails = true;
    const { client, calls } = fakeClient({
      list_invite_codes: () => ok([codeRow(4)]),
      cancel_invite_code: () => (fails ? err('forbidden') : ok(true)),
    });
    await render(<InviteCodes client={client} />);
    await press('Cancel code 4');
    await press('Yes, cancel it');
    expect(await screen.findByText("You can't do that.")).toBeTruthy();
    fails = false;
    await press('Cancel code 4');
    await press('Yes, cancel it');
    expect(await screen.findByText(/^Cancelled /)).toBeTruthy();
    expect(calls('cancel_invite_code')).toHaveLength(2);
  });
});

describe('who used a code', () => {
  test('shows and hides the people who joined with it', async () => {
    const { client, calls } = fakeClient({
      list_invite_codes: () => ok([codeRow(4, { uses: 5, max_uses: 9 }), codeRow(3, { uses: 0 })]),
      list_invite_uses: () =>
        ok([
          person('a1', 'Rosa'),
          person('a2', null),
          person('a3', null, 'pending_rules'),
          person('a4', null, 'deletion_pending'),
        ]),
    });
    const view = await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    expect(calls('list_invite_uses')).toEqual([{ code_id: 4 }]);
    const people = await screen.findAllByTestId('invite-use');
    const shown = [
      'Rosa',
      'Unnamed member',
      'Someone still signing up',
      'An account being deleted',
    ];
    shown.forEach((text, i) => {
      expect(within(people[i] as never).getByText(text)).toBeTruthy();
    });
    // The code counts five uses; one account is gone.
    expect(screen.getByText('Accounts since erased: 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Who used code 3' })).toBeNull();
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

    await press('Who used code 4');
    expect(screen.queryAllByTestId('invite-use')).toHaveLength(0);
  });

  test('says when the server lists only the first people', async () => {
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4, { uses: 250, max_uses: 500 })]),
      list_invite_uses: () =>
        ok(Array.from({ length: 200 }, (_, i) => person(`a${i}`, `Ada ${i}`))),
    });
    await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    expect(await screen.findByText('Only the first 200 people are listed.')).toBeTruthy();
    expect(screen.queryByText(/since erased/)).toBeNull();
  });

  test('a list that arrives after it was closed stays closed, and the newest one wins', async () => {
    const first = deferred<Result<unknown>>();
    const second = deferred<Result<unknown>>();
    let asked = 0;
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4)]),
      list_invite_uses: () => (++asked === 1 ? first.promise : second.promise),
    });
    await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    await press('Who used code 4');
    await press('Who used code 4');
    await act(() => second.resolve(ok([person('a1', 'Rosa')])));
    expect(await screen.findByText('Rosa')).toBeTruthy();
    await act(() => first.resolve(ok([person('a2', 'Bea')])));
    expect(screen.getByText('Rosa')).toBeTruthy();
    expect(screen.queryByText('Bea')).toBeNull();
  });

  test('a list that arrives while closed shows nobody', async () => {
    const uses = deferred<Result<unknown>>();
    const watch = watchGate('uses');
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4)]),
      list_invite_uses: () => uses.promise,
    });
    await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    await press('Who used code 4');
    await act(() => uses.resolve(ok([person('a1', 'Rosa')])));
    await expect(watch.outcomes[0]).resolves.toBe(true);
    expect(watch.applied).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByTestId('invite-use')).toHaveLength(0);
    expect(screen.queryByText('Rosa')).toBeNull();
  });

  test('nothing is applied after the screen closed', async () => {
    const uses = deferred<Result<unknown>>();
    const watch = watchGate('uses');
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4)]),
      list_invite_uses: () => uses.promise,
    });
    const view = await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    await view.unmount();
    await uses.resolve(ok([person('a1', 'Rosa')]));
    await expect(watch.outcomes[0]).resolves.toBe(false);
    expect(watch.applied).not.toHaveBeenCalled();
  });

  test('a failed read says why', async () => {
    const { client } = fakeClient({
      list_invite_codes: () => ok([codeRow(4)]),
      list_invite_uses: () => err('forbidden'),
    });
    await render(<InviteCodes client={client} />);
    await press('Who used code 4');
    expect(await screen.findByText("You can't do that.")).toBeTruthy();
  });
});

describe('older codes', () => {
  const first = Array.from({ length: 50 }, (_, i) => codeRow(100 - i));

  test('a failed page says so and can be asked for again', async () => {
    let fails = true;
    const { client } = fakeClient({
      list_invite_codes: (a) =>
        a.before_id ? (fails ? err('network') : ok([codeRow(1)])) : ok(first),
    });
    await render(<InviteCodes client={client} />);
    await press('Show more codes');
    expect(await screen.findByRole('alert')).toBeTruthy();
    fails = false;
    await press('Show more codes');
    expect(await screen.findByText('Code 1')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a page asked for before the list was read again is dropped', async () => {
    const page = deferred<Result<unknown>>();
    let made = false;
    const { client } = fakeClient({
      list_invite_codes: (a) =>
        a.before_id
          ? page.promise
          : ok(made ? [codeRow(101, { uses: 0 }), ...first.slice(0, 49)] : first),
      create_invite_codes: () => {
        made = true;
        return ok(['AAAAA-00001']);
      },
    });
    await render(<InviteCodes client={client} />);
    await press('Show more codes');
    await press('Make codes');
    await screen.findByText('Code 101');
    await act(() => page.resolve(ok([codeRow(1)])));
    expect(screen.getAllByTestId('invite-code-row')).toHaveLength(50);
    expect(screen.queryByText('Code 1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show more codes' })).toBeEnabled();
  });
});
