import { err, ok, type Client } from '@kv/kernel';

import {
  EMAIL_CODE_RESEND_SECONDS,
  EMAIL_CODE_TTL_SECONDS,
  normalizeCode,
  normalizeEmail,
  requestEmailCode,
  resendWaitSeconds,
  verifyEmailCode,
} from '../index';

type AuthError = { code?: string; status?: number } | null;

function fakeClient(sendError: AuthError = null, verifyError: AuthError = null) {
  const auth = {
    signInWithOtp: jest.fn(async () => ({ data: {}, error: sendError })),
    verifyOtp: jest.fn(async () => ({ data: {}, error: verifyError })),
  };
  return { client: { rpc: jest.fn(), view: jest.fn(), auth } as unknown as Client, auth };
}

const T0 = 1_000_000;

describe('email address and code input', () => {
  it('trims and lowercases a whole address', () => {
    expect(normalizeEmail('  Name@Example.COM ')).toBe('name@example.com');
  });

  it('refuses something that is not an address', () => {
    expect(normalizeEmail('name@')).toBeNull();
    expect(normalizeEmail('name example.com')).toBeNull();
  });

  it('keeps only the digits of a pasted code', () => {
    expect(normalizeCode(' 123 456 ')).toBe('123456');
  });

  it('counts down to the next allowed resend', () => {
    expect(resendWaitSeconds(T0, T0)).toBe(EMAIL_CODE_RESEND_SECONDS);
    expect(resendWaitSeconds(T0, T0 + 15_500)).toBe(EMAIL_CODE_RESEND_SECONDS - 15);
    expect(resendWaitSeconds(T0, T0 + EMAIL_CODE_RESEND_SECONDS * 1000)).toBe(0);
  });
});

describe('requestEmailCode', () => {
  it('sends a code and creates the account on first use', async () => {
    const { client, auth } = fakeClient();
    await expect(requestEmailCode(client, 'Name@Example.com', () => T0)).resolves.toEqual(
      ok({ email: 'name@example.com', sentAt: T0 }),
    );
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'name@example.com',
      options: { shouldCreateUser: true },
    });
  });

  it('does not call the server for a bad address', async () => {
    const { client, auth } = fakeClient();
    await expect(requestEmailCode(client, 'nope')).resolves.toEqual(err('invalid_email'));
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it('reports the send limit', async () => {
    const { client } = fakeClient({ code: 'over_email_send_rate_limit', status: 429 });
    await expect(requestEmailCode(client, 'a@b.co')).resolves.toEqual(err('rate_limited'));
  });

  it('reports other send failures', async () => {
    const { client } = fakeClient({ status: 500 });
    await expect(requestEmailCode(client, 'a@b.co')).resolves.toEqual(err('email_code_failed'));
  });
});

describe('verifyEmailCode', () => {
  it('signs in with a correct code', async () => {
    const { client, auth } = fakeClient();
    await expect(verifyEmailCode(client, 'a@b.co', '123 456', T0, () => T0)).resolves.toEqual(
      ok(null),
    );
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      email: 'a@b.co',
      token: '123456',
      type: 'email',
    });
  });

  it('calls a fresh refused code wrong', async () => {
    const { client } = fakeClient(null, { code: 'otp_expired', status: 403 });
    await expect(
      verifyEmailCode(client, 'a@b.co', '123456', T0, () => T0 + 5_000),
    ).resolves.toEqual(err('code_wrong'));
  });

  it('calls a refused code past its lifetime expired', async () => {
    const { client } = fakeClient(null, { code: 'otp_expired', status: 403 });
    const late = T0 + EMAIL_CODE_TTL_SECONDS * 1000;
    await expect(verifyEmailCode(client, 'a@b.co', '123456', T0, () => late)).resolves.toEqual(
      err('code_expired'),
    );
  });

  it('calls a code that is too short wrong without asking the server', async () => {
    const { client, auth } = fakeClient();
    await expect(verifyEmailCode(client, 'a@b.co', '12', T0)).resolves.toEqual(err('code_wrong'));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('reports a network failure', async () => {
    const { client, auth } = fakeClient();
    auth.verifyOtp.mockRejectedValueOnce(new Error('offline'));
    await expect(verifyEmailCode(client, 'a@b.co', '123456', T0)).resolves.toEqual(err('network'));
  });
});
