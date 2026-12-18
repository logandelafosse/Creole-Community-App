import type { GroupView } from '@kv/groups';
import { err, ok, type Client } from '@kv/kernel';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { JoinButton } from '@/groups/JoinButton';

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
    await render(<JoinButton client={client} group={group} onJoined={onJoined} />);
    const button = screen.getByRole('button', { name: 'Join group' });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(onJoined).toHaveBeenCalledTimes(1);
  });

  test('a refused join can be tried again', async () => {
    let answer: unknown = err('network');
    const { client, rpc } = fakeClient(() => answer);
    await render(<JoinButton client={client} group={group} onJoined={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    answer = ok('joined');
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Join group' })));
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
