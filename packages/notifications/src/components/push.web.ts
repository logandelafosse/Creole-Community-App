// Web has no push in v1 (K71): the in-app list only. Same API as push.ts.
import { ok, type Client, type Result } from '@kv/kernel';

export type RegisterOutcome = 'registered' | 'not_asked' | 'denied' | 'unsupported';

export interface PromptMemory {
  asked(): Promise<boolean>;
  remember(): Promise<void>;
}

export const UNREGISTER_TIMEOUT_MS = 5_000;

export async function registerDevice(
  _client: Client | null,
  _projectId: string | undefined,
  _ask?: PromptMemory,
): Promise<Result<RegisterOutcome>> {
  return ok('unsupported');
}

export async function unregisterDevice(
  _client: Client | null,
  _projectId?: string,
): Promise<Result<null>> {
  return ok(null);
}

export function setShownPath(_path: string | null): void {}

export function usePushTaps(_open: (path: string) => void): void {}
