// The whole run's deadline (PRD 3.6: an answer within 20 seconds). Every
// outside step (member check, settings, admit, find, create, record) starts
// only before it and is cut off at it, so a GitHub create always starts within
// 20 seconds of the item's admission, inside admit_feedback's 60-second
// in-flight window (0082).

import { err, type Result } from '../_shared/result.ts';

export const RUN_BUDGET_MS = 20_000;

export interface Budget {
  /** Milliseconds left; 0 once the deadline has passed. */
  left(): number;
  /** The step's answer; timeout, without starting it, past the deadline, or once it runs past it. */
  run<T>(step: () => PromiseLike<Result<T>>): Promise<Result<T>>;
}

export function runBudget(startedAt: number, totalMs: number, now: () => number): Budget {
  const left = () => Math.max(0, startedAt + totalMs - now());
  return {
    left,
    run: async (step) => {
      const ms = left();
      if (ms <= 0) return err('timeout');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<Result<never>>((resolve) => {
        timer = setTimeout(() => resolve(err('timeout')), ms);
      });
      try {
        return await Promise.race([step(), late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
