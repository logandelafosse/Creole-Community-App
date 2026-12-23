import { ok, type Result } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';

import { deferred } from '../../../../tools/jest/deferred';
import {
  createFeedbackStore,
  feedbackOwner,
  newFeedback,
  useFeedbackItems,
  useFeedbackMemberCode,
  useFeedbackQuota,
  useFeedbackSettings,
  type FeedbackItem,
  type FeedbackStore,
} from '../index';
import { fakeClient, idMaker, memoryStorage, watchGate } from './fakes';

afterEach(() => jest.restoreAllMocks());

const row = (max: number) => ({
  enabled: true,
  visitor_enabled: true,
  attach_member_code: true,
  screenshots_enabled: true,
  max_text_chars: max,
  max_screenshots: 3,
  crash_exception: true,
});

test('reads the settings once and gives the limit', async () => {
  const { client, rpc } = fakeClient();
  rpc.mockResolvedValue(ok([row(1500)]));
  const { result } = await renderHook(() => useFeedbackSettings(client, 'a1'));
  await act(async () => undefined);
  expect(result.current?.maxTextChars).toBe(1500);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('feedback_settings', {});
});

test('a read that finishes after the screen closed changes nothing', async () => {
  const { client, rpc } = fakeClient();
  const late = deferred<Result<unknown>>();
  rpc.mockReturnValue(late.promise);
  const gate = watchGate('settings');
  const { unmount } = await renderHook(() => useFeedbackSettings(client, 'a1'));
  await unmount();
  await act(() => late.resolve(ok([row(1500)])));
  expect(await Promise.all(gate.outcomes)).toEqual([false]);
  expect(gate.applied).not.toHaveBeenCalled();
});

test("after another account signs in, the old account's read is dropped and read again", async () => {
  const { client, rpc } = fakeClient();
  const first = deferred<Result<unknown>>();
  rpc.mockReturnValueOnce(first.promise).mockResolvedValue(ok([row(900)]));
  const { result, rerender } = await renderHook(
    ({ who }: { who: string }) => useFeedbackSettings(client, who),
    { initialProps: { who: 'a1' } },
  );
  await rerender({ who: 'a2' });
  await act(async () => undefined);
  await act(() => first.resolve(ok([row(1500)])));
  expect(result.current?.maxTextChars).toBe(900);
  expect(rpc).toHaveBeenCalledTimes(2);
});

test('a failed read leaves the default to the screen', async () => {
  const { client, rpc } = fakeClient();
  rpc.mockResolvedValue({ ok: false, code: 'network' } as Result<unknown>);
  const { result } = await renderHook(() => useFeedbackSettings(client, null));
  await act(async () => undefined);
  expect(result.current).toBeNull();
});

describe('useFeedbackItems', () => {
  const ids = idMaker();
  const item = (text: string) => newFeedback({ kind: 'problem', text }, ids);

  test("reads the account's list, and again when the version changes", async () => {
    const store = createFeedbackStore(memoryStorage());
    await store.save(feedbackOwner('a1'), item('First'), 'later');
    const { result, rerender } = await renderHook(
      ({ v }: { v: number }) => useFeedbackItems(store, 'a1', v),
      { initialProps: { v: 0 } },
    );
    await act(async () => undefined);
    expect(result.current?.map((i) => (i.state === 'waiting' ? i.text : ''))).toEqual(['First']);
    await store.save(feedbackOwner('a1'), item('Second'), 'later');
    await rerender({ v: 1 });
    await act(async () => undefined);
    expect(result.current).toHaveLength(2);
  });

  test("another account's list never shows, even while the new one is read", async () => {
    const late = deferred<FeedbackItem[]>();
    const list = jest.fn(async (account: string | null) =>
      account === 'a1' ? [item('Mine')] : late.promise,
    );
    const store = { list } as unknown as FeedbackStore;
    const { result, rerender } = await renderHook(
      ({ who }: { who: string }) => useFeedbackItems(store, who, 0),
      { initialProps: { who: 'a1' } },
    );
    await act(async () => undefined);
    expect(result.current).toHaveLength(1);
    await rerender({ who: 'a2' });
    expect(result.current).toBeNull();
    await act(() => late.resolve([]));
    expect(result.current).toEqual([]);
  });

  test('a read that finishes after the screen closed changes nothing', async () => {
    const late = deferred<FeedbackItem[]>();
    const store = { list: () => late.promise } as unknown as FeedbackStore;
    const gate = watchGate('items');
    const { unmount } = await renderHook(() => useFeedbackItems(store, 'a1', 0));
    await unmount();
    await act(() => late.resolve([item('Late')]));
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
  });

  test('two reads out of order: the newest wins', async () => {
    const first = deferred<FeedbackItem[]>();
    const second = deferred<FeedbackItem[]>();
    const list = jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = { list } as unknown as FeedbackStore;
    const { result, rerender } = await renderHook(
      ({ v }: { v: number }) => useFeedbackItems(store, 'a1', v),
      { initialProps: { v: 0 } },
    );
    await rerender({ v: 1 });
    await act(() => second.resolve([item('New')]));
    await act(() => first.resolve([item('Old'), item('Older')]));
    expect(result.current).toHaveLength(1);
  });
});

describe('useFeedbackQuota', () => {
  const quota = (used: number) =>
    ok([{ daily_limit: 5, used, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);

  test("reads the member's quota and says when the limit is reached", async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValue(quota(5));
    const { result } = await renderHook(() => useFeedbackQuota(client, 'a1'));
    await act(async () => undefined);
    expect(result.current).toMatchObject({ used: 5, dailyLimit: 5, atLimit: true });
    expect(rpc).toHaveBeenCalledWith('feedback_quota', {});
  });

  test('a visitor has no quota to read', async () => {
    const { client, rpc } = fakeClient();
    const { result } = await renderHook(() => useFeedbackQuota(client, null));
    await act(async () => undefined);
    expect(result.current).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  test('a failed read leaves both types on (null)', async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValue({ ok: false, code: 'network' } as Result<unknown>);
    const { result } = await renderHook(() => useFeedbackQuota(client, 'a1'));
    await act(async () => undefined);
    expect(result.current).toBeNull();
  });

  test("after another account signs in, the old account's quota never shows", async () => {
    const { client, rpc } = fakeClient();
    const first = deferred<Result<unknown>>();
    const second = deferred<Result<unknown>>();
    rpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = await renderHook(
      ({ who }: { who: string }) => useFeedbackQuota(client, who),
      { initialProps: { who: 'a1' } },
    );
    await rerender({ who: 'a2' });
    await act(() => first.resolve(quota(5)));
    expect(result.current).toBeNull();
    await act(() => second.resolve(quota(1)));
    expect(result.current).toMatchObject({ used: 1, atLimit: false });
  });

  test('a read that finishes after the screen closed changes nothing', async () => {
    const { client, rpc } = fakeClient();
    const late = deferred<Result<unknown>>();
    rpc.mockReturnValue(late.promise);
    const gate = watchGate('quota');
    const { unmount } = await renderHook(() => useFeedbackQuota(client, 'a1'));
    await unmount();
    await act(() => late.resolve(quota(5)));
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
  });
});

describe('useFeedbackMemberCode', () => {
  test("reads the member's own code once", async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValue(ok('M-7F3A9'));
    const { result } = await renderHook(() => useFeedbackMemberCode(client, 'a1'));
    await act(async () => undefined);
    expect(result.current).toEqual({ state: 'read', code: 'M-7F3A9' });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('feedback_member_code', {});
  });

  test('null from the server means member codes are off', async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValue(ok(null));
    const { result } = await renderHook(() => useFeedbackMemberCode(client, 'a1'));
    await act(async () => undefined);
    expect(result.current).toEqual({ state: 'read', code: null });
  });

  test('a visitor, or no client, reads nothing', async () => {
    const { client, rpc } = fakeClient();
    const visitor = await renderHook(() => useFeedbackMemberCode(client, null));
    const none = await renderHook(() => useFeedbackMemberCode(null, 'a1'));
    await act(async () => undefined);
    expect(visitor.result.current).toEqual({ state: 'loading' });
    expect(none.result.current).toEqual({ state: 'loading' });
    expect(rpc).not.toHaveBeenCalled();
  });

  test('a failed read, or one that throws, says so', async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValueOnce({ ok: false, code: 'network' } as Result<unknown>);
    const failed = await renderHook(() => useFeedbackMemberCode(client, 'a1'));
    await act(async () => undefined);
    expect(failed.result.current).toEqual({ state: 'failed' });
    rpc.mockRejectedValueOnce(new Error('boom'));
    const thrown = await renderHook(() => useFeedbackMemberCode(client, 'a2'));
    await act(async () => undefined);
    expect(thrown.result.current).toEqual({ state: 'failed' });
  });

  test('a new attempt reads again; the last read stays until it lands', async () => {
    const { client, rpc } = fakeClient();
    const second = deferred<Result<unknown>>();
    rpc
      .mockResolvedValueOnce({ ok: false, code: 'network' } as Result<unknown>)
      .mockReturnValueOnce(second.promise);
    const { result, rerender } = await renderHook(
      ({ attempt }: { attempt: number }) => useFeedbackMemberCode(client, 'a1', attempt),
      { initialProps: { attempt: 0 } },
    );
    await act(async () => undefined);
    expect(result.current).toEqual({ state: 'failed' });
    await rerender({ attempt: 0 });
    expect(rpc).toHaveBeenCalledTimes(1);
    await rerender({ attempt: 1 });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ state: 'failed' });
    await act(() => second.resolve(ok('M-7F3A9')));
    expect(result.current).toEqual({ state: 'read', code: 'M-7F3A9' });
  });

  test("after another account signs in, the old account's code never shows", async () => {
    const { client, rpc } = fakeClient();
    const first = deferred<Result<unknown>>();
    const second = deferred<Result<unknown>>();
    rpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = await renderHook(
      ({ who }: { who: string | null }) => useFeedbackMemberCode(client, who),
      { initialProps: { who: 'a1' as string | null } },
    );
    await rerender({ who: 'a2' });
    await act(() => first.resolve(ok('M-AAAAA')));
    expect(result.current).toEqual({ state: 'loading' });
    await act(() => second.resolve(ok('M-BBBBB')));
    expect(result.current).toEqual({ state: 'read', code: 'M-BBBBB' });
    // Signed out: the member's code goes with them.
    await rerender({ who: null });
    expect(result.current).toEqual({ state: 'loading' });
  });

  test('a read that finishes after the screen closed changes nothing', async () => {
    const { client, rpc } = fakeClient();
    const late = deferred<Result<unknown>>();
    rpc.mockReturnValue(late.promise);
    const gate = watchGate('memberCode');
    const { unmount } = await renderHook(() => useFeedbackMemberCode(client, 'a1'));
    await unmount();
    await act(() => late.resolve(ok('M-7F3A9')));
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
  });

  test('a read that fails after the screen closed changes nothing either', async () => {
    const { client, rpc } = fakeClient();
    const late = deferred<Result<unknown>>();
    rpc.mockReturnValue(late.promise);
    const gate = watchGate('memberCode');
    const { unmount } = await renderHook(() => useFeedbackMemberCode(client, 'a1'));
    await unmount();
    await act(() => late.reject(new Error('boom')));
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
  });
});
