import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';

import { SENDER_RETRY_MS, useSenderNames } from '@/messages/senderNames';

const mockGetActor = jest.fn();
jest.mock('@kv/actors', () => ({
  getActor: (_client: unknown, id: string) => mockGetActor(id),
}));

const client = {} as Client;
const named = (name: string) => ok({ name }) as Result<unknown>;
const calls = (id: string) => mockGetActor.mock.calls.filter((c) => c[0] === id).length;
const flush = () => act(async () => undefined);

beforeEach(() => {
  jest.useFakeTimers();
  mockGetActor.mockReset();
});
afterEach(() => jest.useRealTimers());

test('keeps a hidden profile as unknown, and tries a failed lookup again', async () => {
  let failures = 1;
  mockGetActor.mockImplementation(async (id: string) =>
    id === 'b1'
      ? named('Rosa')
      : id === 'c1'
        ? err('not_found')
        : failures-- > 0
          ? err('network')
          : named('Dee'),
  );
  const { result } = await renderHook(() => useSenderNames(client, ['b1', 'c1', 'd1']));
  await flush();
  expect(['b1', 'c1', 'd1'].map((id) => result.current(id))).toEqual(['Rosa', null, null]);

  await act(async () => jest.advanceTimersByTime(SENDER_RETRY_MS));
  await flush();
  expect(result.current('d1')).toBe('Dee');
  // Only the failed one was asked again.
  expect([calls('b1'), calls('c1'), calls('d1')]).toEqual([1, 1, 2]);
});

test('a new sender is looked up alone, even while others are still loading', async () => {
  let answer: (r: Result<unknown>) => void = () => undefined;
  mockGetActor.mockImplementation((id: string) =>
    id === 'b1' ? new Promise((r) => (answer = r)) : Promise.resolve(named('Eve')),
  );
  const { result, rerender } = await renderHook(
    ({ ids }: { ids: string[] }) => useSenderNames(client, ids),
    { initialProps: { ids: ['b1'] } },
  );
  await rerender({ ids: ['b1', 'e1'] });
  await flush();
  await act(async () => answer(named('Rosa')));
  await flush();
  expect([result.current('b1'), result.current('e1')]).toEqual(['Rosa', 'Eve']);
  expect([calls('b1'), calls('e1')]).toEqual([1, 1]);
});

test('looks a failing name up 3 times in all (TRIES), then stops', async () => {
  mockGetActor.mockResolvedValue(err('network'));
  await renderHook(() => useSenderNames(client, ['d1']));
  for (let i = 0; i < 5; i++) {
    await act(async () => jest.advanceTimersByTime(SENDER_RETRY_MS));
    await flush();
  }
  expect(calls('d1')).toBe(3);
});

test('looks nothing up again once the screen is gone', async () => {
  mockGetActor.mockResolvedValue(err('network'));
  const hook = await renderHook(() => useSenderNames(client, ['d1']));
  await hook.unmount();
  await flush();
  await act(async () => jest.advanceTimersByTime(SENDER_RETRY_MS * 3));
  expect(calls('d1')).toBe(1);
});
