import { ok, type Result } from '@kv/kernel';
import { act, renderHook } from '@testing-library/react-native';

import { deferred } from '../../../../tools/jest/deferred';
import { useFeedbackSettings } from '../index';
import { fakeClient } from './fakes';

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
  const { result, unmount } = await renderHook(() => useFeedbackSettings(client, 'a1'));
  await unmount();
  await act(() => late.resolve(ok([row(1500)])));
  expect(result.current).toBeNull();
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
