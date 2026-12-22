import { act, renderHook } from '@testing-library/react-native';
import { deferred } from '../../../../tools/jest/deferred';
import { RequestGate, useRequestGate } from '../requests';

describe('RequestGate.latest', () => {
  it('applies only the newest call when results arrive out of order', async () => {
    const gate = new RequestGate();
    const first = deferred<string>();
    const second = deferred<string>();
    const applied: string[] = [];
    const a = gate.latest(
      'k',
      () => first.promise,
      (v) => applied.push(v),
    );
    const b = gate.latest(
      'k',
      () => second.promise,
      (v) => applied.push(v),
    );
    await second.resolve('second');
    await first.resolve('first');
    expect(await b).toBe(true);
    expect(await a).toBe(false);
    expect(applied).toEqual(['second']);
  });

  it('drops a result that arrives after close, and swallows its error', async () => {
    const gate = new RequestGate();
    const ok = deferred<string>();
    const bad = deferred<string>();
    const applied: string[] = [];
    const a = gate.latest(
      'a',
      () => ok.promise,
      (v) => applied.push(v),
    );
    const b = gate.latest(
      'b',
      () => bad.promise,
      (v) => applied.push(v),
    );
    gate.close();
    await ok.resolve('late');
    await bad.reject(new Error('late failure'));
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    expect(applied).toEqual([]);
  });

  it('drops a result started under another account', async () => {
    const gate = new RequestGate();
    gate.setScope('account-1');
    const draft = deferred<string>();
    const applied: string[] = [];
    const call = gate.latest(
      'draft',
      () => draft.promise,
      (v) => applied.push(v),
    );
    gate.setScope('account-2');
    await draft.resolve('account 1 draft');
    expect(await call).toBe(false);
    expect(applied).toEqual([]);
  });

  it('passes an error through while the call is still current', async () => {
    const gate = new RequestGate();
    await expect(
      gate.latest(
        'k',
        () => Promise.reject(new Error('x')),
        () => {},
      ),
    ).rejects.toThrow('x');
  });
});

describe('RequestGate.shared', () => {
  it('gives callers the same in-flight request, then starts a new one', async () => {
    const gate = new RequestGate();
    const d = deferred<number>();
    const fn = jest.fn(() => d.promise);
    const a = gate.shared('media:1', fn);
    const b = gate.shared('media:1', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    await d.resolve(7);
    expect(await a).toBe(7);
    expect(await b).toBe(7);
    void gate.shared('media:1', () => Promise.resolve(8));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('RequestGate.serial', () => {
  it('runs one call at a time and only the last waiting call (the last tap wins)', async () => {
    const gate = new RequestGate();
    const sends: string[] = [];
    const first = deferred<void>();
    const like = gate.serial('like:p1', () => (sends.push('like'), first.promise));
    const unlike = gate.serial('like:p1', () => (sends.push('unlike'), Promise.resolve()));
    const likeAgain = gate.serial('like:p1', () => (sends.push('like again'), Promise.resolve()));
    expect(sends).toEqual(['like']);
    await first.resolve();
    expect(await like).toBe(true);
    expect(await unlike).toBe(false);
    expect(await likeAgain).toBe(true);
    expect(sends).toEqual(['like', 'like again']);
  });

  it('drops waiting calls on close', async () => {
    const gate = new RequestGate();
    const first = deferred<void>();
    const sends: string[] = [];
    const a = gate.serial('k', () => (sends.push('a'), first.promise));
    const b = gate.serial('k', () => (sends.push('b'), Promise.resolve()));
    gate.close();
    await first.resolve();
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    expect(sends).toEqual(['a']);
  });
});

describe('useRequestGate', () => {
  it('closes on unmount and drops results from an earlier account', async () => {
    const { result, rerender, unmount } = await renderHook(
      ({ account }: { account: string }) => useRequestGate(account),
      { initialProps: { account: 'a1' } },
    );
    const applied: string[] = [];
    const before = deferred<string>();
    const call = result.current.latest(
      'me',
      () => before.promise,
      (v) => applied.push(v),
    );
    await rerender({ account: 'a2' });
    await act(() => before.resolve('a1 profile'));
    expect(await call).toBe(false);

    const after = deferred<string>();
    const late = result.current.latest(
      'me',
      () => after.promise,
      (v) => applied.push(v),
    );
    await unmount();
    await act(() => after.resolve('late'));
    expect(await late).toBe(false);
    expect(applied).toEqual([]);
  });
});
