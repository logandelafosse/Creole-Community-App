// Test doubles shared by the feedback tests: device storage in memory, a client
// that records every call, and ids made in order.
import { ok, type Client, type Result, type StorageAdapter } from '@kv/kernel';

import type { FeedbackEnv } from '../index';

export type MemoryStorage = StorageAdapter & { data: Map<string, string> };

export function memoryStorage(): MemoryStorage {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    removeItem: async (key) => {
      data.delete(key);
    },
  };
}

/** Ids in a valid UUID shape, numbered from 1. */
export function idMaker() {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  };
}

/** The member code the fake client reads for a member (api.feedback_member_code). */
export const MEMBER_CODE = 'M-7F3A9';

/**
 * A client that records every call. Reads answer by name from `reads` (a
 * Result, or a promise of one for a read that finishes when a test says);
 * the member code reads MEMBER_CODE and any other read an empty list.
 */
export function fakeClient(
  answer: Result<unknown> = ok({ reference: '7KQ-4M2' }),
  reads: Record<string, Result<unknown> | Promise<Result<unknown>>> = {},
) {
  const invoke = jest.fn(async (_name: string, _body: Record<string, unknown>) => answer);
  const all: Record<string, Result<unknown> | Promise<Result<unknown>>> = {
    feedback_member_code: ok(MEMBER_CODE),
    ...reads,
  };
  const rpc = jest.fn(
    async (name: string, _args: unknown): Promise<Result<unknown>> => all[name] ?? ok([]),
  );
  const view = jest.fn(async () => ok([]));
  return { client: { invoke, rpc, view } as unknown as Client, invoke, rpc, view };
}

export const memberEnv: FeedbackEnv = {
  app: { version: '1.0.0', build: '42', variant: 'prod', platform: 'android', uiLanguage: 'en' },
  device: { model: 'Pixel 8', os: 'Android 15' },
  signedIn: true,
  deviceId: null,
  memberCode: MEMBER_CODE,
};

export const visitorEnv: FeedbackEnv = {
  ...memberEnv,
  app: { ...memberEnv.app, platform: 'web' },
  device: { model: 'Firefox', os: 'Linux' },
  signedIn: false,
  deviceId: '11111111-2222-4333-8444-555555555555',
  memberCode: null,
};

export { watchGate } from '../../../../tools/jest/watchGate';
