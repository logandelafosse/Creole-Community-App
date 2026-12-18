import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';

import { useReactions, type Likeable } from '@/feed/useReactions';

type Item = Likeable & { commentCount: number };

const item = (id: string, likes = 1): Item => ({
  id,
  reactions: { like: likes },
  myReaction: null,
  commentCount: 0,
});

// Each react call waits until the test settles it, in any order.
function slowClient() {
  const pending: { args: Record<string, unknown>; settle: (r: Result<unknown>) => void }[] = [];
  const rpc = jest.fn(
    (_name: string, args: Record<string, unknown>) =>
      new Promise<Result<unknown>>((settle) => pending.push({ args, settle })),
  );
  return { client: { rpc } as unknown as Client, pending };
}

async function mount(client: Client, items: Item[], type: 'post' | 'comment' = 'comment') {
  const onError = jest.fn();
  const hook = await renderHook(
    ({ list }: { list: Item[] }) => useReactions(client, type, list, onError),
    { initialProps: { list: items } },
  );
  return { hook, onError };
}

describe('useReactions', () => {
  test('sends a comment target type and shows the tap at once', async () => {
    const { client, pending } = slowClient();
    const { hook } = await mount(client, [item('c1')]);
    await act(async () => hook.result.current.toggle('c1'));
    expect(hook.result.current.items[0]).toMatchObject({
      myReaction: 'like',
      reactions: { like: 2 },
    });
    expect(pending.map((p) => p.args)).toEqual([
      { target_type: 'comment', target_id: 'c1', kind: 'like' },
    ]);
  });

  test('two quick taps send one at a time, so the server ends on the last one', async () => {
    const { client, pending } = slowClient();
    const { hook } = await mount(client, [item('c1')]);
    await act(async () => hook.result.current.toggle('c1'));
    await act(async () => hook.result.current.toggle('c1'));
    // The second tap waits for the first: two in flight could land out of order.
    expect(pending).toHaveLength(1);
    expect(hook.result.current.items[0]?.myReaction).toBeNull();
    await act(async () => pending[0]!.settle(ok(null)));
    expect(pending.map((p) => p.args)).toEqual([
      { target_type: 'comment', target_id: 'c1', kind: 'like' },
      { target_type: 'comment', target_id: 'c1' },
    ]);
    await act(async () => pending[1]!.settle(ok(null)));
    expect(hook.result.current.items[0]).toMatchObject({
      myReaction: null,
      reactions: { like: 1 },
    });
  });

  test('a refused tap goes back to what the server last took and reports the code', async () => {
    const { client, pending } = slowClient();
    const { hook, onError } = await mount(client, [item('c1')]);
    await act(async () => hook.result.current.toggle('c1'));
    await act(async () => pending[0]!.settle(err('rate_limited')));
    expect(hook.result.current.items[0]).toMatchObject({
      myReaction: null,
      reactions: { like: 1 },
    });
    expect(onError).toHaveBeenCalledWith('rate_limited');
  });

  test('a local copy with the same counts keeps the tap; a newer read shows the server', async () => {
    const { client, pending } = slowClient();
    const first = item('p1');
    const { hook } = await mount(client, [first], 'post');
    await act(async () => hook.result.current.toggle('p1'));
    await act(async () => pending[0]!.settle(ok(null)));
    // A new comment changes the post, not its reactions.
    await hook.rerender({ list: [{ ...first, commentCount: 1 }] });
    expect(hook.result.current.items[0]).toMatchObject({ myReaction: 'like', commentCount: 1 });
    await hook.rerender({ list: [item('p1', 7)] });
    expect(hook.result.current.items[0]).toMatchObject({
      myReaction: null,
      reactions: { like: 7 },
    });
  });
});
