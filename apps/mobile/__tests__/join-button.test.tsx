import type { GroupView } from '@kv/groups';
import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import {
  act,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react-native';

import { useGroupsVersion } from '@/groups/changed';
import { JoinButton } from '@/groups/JoinButton';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';
import { watchGate } from '../../../tools/jest/watchGate';

configure({ defaultIncludeHiddenElements: true });
afterEach(() => jest.restoreAllMocks());

const group: GroupView = {
  id: 'g1',
  name: 'Porch Talk',
  description: null,
  photoMediaId: null,
  visibility: 'public',
  joinPolicy: 'open',
  memberCount: 3,
  myRole: null,
  membership: 'none',
  may: { read: true, post: false, join: true, leave: false, seeMembers: false },
};

function fakeClient(answer: () => unknown) {
  const rpc = jest.fn(async () => answer());
  return { client: { rpc } as unknown as Client, rpc };
}

describe('JoinButton', () => {
  test('a second press while the group reloads sends no second join', async () => {
    const { client, rpc } = fakeClient(() => ok('joined'));
    const onJoined = jest.fn();
    await render(
      <JoinButton client={client} group={group} onJoined={onJoined} onWithdrawn={jest.fn()} />,
    );
    const button = screen.getByRole('button', { name: 'Join group' });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(onJoined).toHaveBeenCalledTimes(1);
  });

  test('a refused join can be tried again', async () => {
    let answer: unknown = err('network');
    const { client, rpc } = fakeClient(() => answer);
    await render(
      <JoinButton client={client} group={group} onJoined={jest.fn()} onWithdrawn={jest.fn()} />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    answer = ok('joined');
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Join group' })));
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

describe('Requested', () => {
  const asked: GroupView = {
    ...group,
    joinPolicy: 'approval',
    membership: 'requested',
    may: { ...group.may, join: false },
  };
  const TITLE = 'Withdraw your request to join Porch Talk?';

  async function show(answer: () => unknown) {
    const { client, rpc } = fakeClient(answer);
    const onWithdrawn = jest.fn();
    const ui = (shown: GroupView) => (
      <>
        <JoinButton client={client} group={shown} onJoined={jest.fn()} onWithdrawn={onWithdrawn} />
        <PortalHost />
      </>
    );
    const view = await render(ui(asked));
    return { view, ui, rpc, onWithdrawn };
  }
  const open = () => fireEvent.press(screen.getByRole('button', { name: 'Requested' }));
  const confirm = () => fireEvent.press(screen.getByRole('button', { name: 'Withdraw request' }));

  test('asks first, then takes the request back and tells the lists of groups', async () => {
    const { result } = await renderHook(() => useGroupsVersion());
    const before = result.current;
    const { view, rpc, onWithdrawn } = await show(() => ok(null));
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await open();
    expect(screen.getByRole('header', { name: TITLE })).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    await confirm();
    expect(rpc).toHaveBeenCalledWith('leave', { group: 'g1' });
    expect(onWithdrawn).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('header', { name: TITLE })).toBeNull();
    expect(result.current).toBe(before + 1);
  });

  test('Keep it changes nothing', async () => {
    const { rpc } = await show(() => ok(null));
    await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('header', { name: TITLE })).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  test('a failure says why and can be tried again; a second press sends nothing more', async () => {
    const second = deferred<unknown>();
    const answers = [err('network'), second.promise];
    const { rpc, onWithdrawn } = await show(() => answers.shift());
    await open();
    await confirm();
    expect(await screen.findByRole('alert')).toBeTruthy();
    await confirm();
    await confirm();
    expect(rpc).toHaveBeenCalledTimes(2);
    await act(() => second.resolve(ok(null)));
    expect(onWithdrawn).toHaveBeenCalledTimes(1);
  });

  test('an answer after the screen closed only tells the lists of groups', async () => {
    const { result } = await renderHook(() => useGroupsVersion());
    const before = result.current;
    const gate = watchGate('withdraw');
    const late = deferred<unknown>();
    const { view, onWithdrawn } = await show(() => late.promise);
    await open();
    await confirm();
    await view.unmount();
    await act(() => late.resolve(ok(null)));
    expect(await gate.outcomes[0]).toBe(false);
    expect(onWithdrawn).not.toHaveBeenCalled();
    expect(result.current).toBe(before + 1);
  });

  test('the question goes away when the request is answered meanwhile', async () => {
    const { view, ui } = await show(() => ok(null));
    await open();
    await view.rerender(ui({ ...asked, membership: 'member', may: { ...asked.may, leave: true } }));
    expect(screen.queryByRole('header', { name: TITLE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Requested' })).toBeNull();
  });
});
