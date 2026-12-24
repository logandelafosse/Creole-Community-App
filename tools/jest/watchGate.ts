import { RequestGate } from '@kv/kernel';

/**
 * Watches the request gate's latest() calls for one key. After unmount React
 * never renders again, so neither result.current nor the screen can show a
 * late setState; this shows the drop itself: `outcomes` holds what each call
 * resolved to (false when its result was dropped) and `applied` records every
 * result that reached the hook's setter. Restore with jest.restoreAllMocks().
 */
export function watchGate(key: string) {
  const latest = RequestGate.prototype.latest;
  const outcomes: Promise<boolean>[] = [];
  const applied = jest.fn();
  jest.spyOn(RequestGate.prototype, 'latest').mockImplementation(function (
    this: RequestGate,
    k: string,
    fn: () => Promise<unknown>,
    apply: (value: unknown) => void,
  ) {
    if (k !== key) return latest.call(this, k, fn, apply);
    const outcome = latest.call(this, k, fn, (value: unknown) => {
      applied(value);
      apply(value);
    });
    outcomes.push(outcome);
    return outcome;
  } as typeof latest);
  return { outcomes, applied };
}
