// Keys for sends that add something (a post, a comment, a message, an event, a
// group). When an answer is lost, nobody on this side knows whether the
// database did the work. Sending the same thing again with the same key is
// safe: the database answers a repeat with the first result and stores nothing
// (migration 0150). Something else gets a key of its own.
import type { Result } from './result';

/** Codes after which the server may still have done the work: its answer never came. */
const LOST = new Set(['network', 'timeout', 'unknown']);
export const isLostAnswer = (code: string): boolean => LOST.has(code);

/** What was sent without hearing back, as compared text, and its key. */
export type UnansweredSend = { content: string; key: string };

export class SendKey {
  private last: UnansweredSend | null = null;

  constructor(private readonly makeId: () => string) {}

  /** The last send whose answer hasn't come, for a draft to keep. */
  get unanswered(): UnansweredSend | null {
    return this.last;
  }

  /**
   * Sends `content` with its key: the one it had when it is what went
   * unanswered before, else a new one. A refusal of the first try settles it:
   * nothing was stored. Once an answer was lost, only success or
   * `repeat_differs` does: any other refusal (signed out, too busy) can come
   * before the database looks at the key, so the lost try may still be stored.
   */
  async send<T>(content: unknown, send: (key: string) => Promise<Result<T>>): Promise<Result<T>> {
    const text = JSON.stringify(content);
    const before = this.last?.content === text ? this.last : null;
    const mine = before ?? { content: text, key: this.makeId() };
    this.last = mine;
    const res = await send(mine.key);
    const settled = res.ok || res.code === 'repeat_differs' || (!before && !isLostAnswer(res.code));
    if (settled && this.last === mine) this.last = null;
    return res;
  }

  /** The next send is a new one, even if it says the same. */
  renew(): void {
    this.last = null;
  }

  /** Carries on from what a saved draft kept. */
  resume(saved: UnansweredSend | null): void {
    this.last = saved;
  }
}
