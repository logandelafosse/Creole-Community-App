// Guards for async calls made from components. Late, repeated and
// out-of-order results caused most second review rounds (a sheet updated
// after it closed, a draft written back after sign-out, an optimistic like
// never cleared, a storm of identical media requests). Use these instead of a
// bare `await` followed by setState.
//
// - latest(key, fn, apply): only the newest call for `key` applies its result.
// - shared(key, fn): callers while one is in flight get the same promise.
// - serial(key, fn, apply): one call at a time per key; a call made while one
//   runs waits, and only the last waiting call runs (the last tap wins).
//
// Every `apply` is skipped once the gate is closed (the component unmounted)
// or its scope changed (another account signed in), so a result for an old
// screen or account never lands. Platform-neutral: no React Native.
import { useEffect, useState } from 'react';

type Queued = { run: () => Promise<void>; drop: () => void };

export class RequestGate {
  private scope: unknown = undefined;
  private epoch = 0;
  private open = true;
  private newest = new Map<string, number>();
  private inFlight = new Map<string, Promise<unknown>>();
  private running = new Set<string>();
  private waiting = new Map<string, Queued>();

  /** Results started under another scope (an account id) are dropped. */
  setScope(scope: unknown): void {
    if (Object.is(scope, this.scope)) return;
    this.scope = scope;
    this.epoch += 1;
    this.inFlight.clear();
  }

  /** The owner is gone: no `apply` runs after this until reopen(). */
  close(): void {
    this.open = false;
    this.epoch += 1;
    this.inFlight.clear();
    for (const q of this.waiting.values()) q.drop();
    this.waiting.clear();
  }

  reopen(): void {
    this.open = true;
  }

  /** Whether work started at `epoch` may still change state. */
  private current(epoch: number): boolean {
    return this.open && epoch === this.epoch;
  }

  /** Runs fn; applies its result only if this is still the newest call for key. */
  async latest<T>(key: string, fn: () => Promise<T>, apply: (value: T) => void): Promise<boolean> {
    const epoch = this.epoch;
    const call = (this.newest.get(key) ?? 0) + 1;
    this.newest.set(key, call);
    let value: T;
    try {
      value = await fn();
    } catch (e) {
      if (this.current(epoch) && this.newest.get(key) === call) throw e;
      return false;
    }
    if (!this.current(epoch) || this.newest.get(key) !== call) return false;
    apply(value);
    return true;
  }

  /** One call per key at a time: a second caller shares the first one's promise. */
  shared<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const p = fn().finally(() => {
      if (this.inFlight.get(key) === p) this.inFlight.delete(key);
    });
    this.inFlight.set(key, p);
    return p;
  }

  /**
   * One call at a time per key. A call made while one runs waits; a newer call
   * replaces a waiting one (which resolves false). Resolves true when `apply` ran.
   */
  serial<T>(key: string, fn: () => Promise<T>, apply?: (value: T) => void): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const epoch = this.epoch;
      const run = async () => {
        this.running.add(key);
        try {
          const value = await fn();
          if (this.current(epoch)) {
            apply?.(value);
            resolve(true);
          } else resolve(false);
        } catch (e) {
          if (this.current(epoch)) reject(e);
          else resolve(false);
        } finally {
          this.running.delete(key);
          const next = this.waiting.get(key);
          if (next) {
            this.waiting.delete(key);
            void next.run();
          }
        }
      };
      if (!this.running.has(key)) {
        void run();
        return;
      }
      this.waiting.get(key)?.drop();
      this.waiting.set(key, { run, drop: () => resolve(false) });
    });
  }
}

/**
 * A RequestGate for one component: closed on unmount, and dropping results
 * from an earlier `scope` (pass the signed-in account id). Call it before the
 * effects that use it, so its scope is set first.
 */
export function useRequestGate(scope?: unknown): RequestGate {
  const [gate] = useState(() => new RequestGate());
  useEffect(() => {
    gate.setScope(scope);
  }, [gate, scope]);
  useEffect(() => {
    gate.reopen();
    return () => gate.close();
  }, [gate]);
  return gate;
}
