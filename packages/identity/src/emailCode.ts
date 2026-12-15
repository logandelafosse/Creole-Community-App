// Sign-in with a code sent by email: no password, and the first correct code
// creates the account (the auth trigger from K26 adds it in pending_age).
//
// Supabase answers a wrong code and an expired code with the same error
// (`otp_expired`), so the difference is worked out here from when the code
// was sent. EMAIL_CODE_TTL_SECONDS must match the project's email OTP expiry.
import { err, ok, type Client, type Result } from '@kv/kernel';

/** How long a code works. Supabase's default email OTP expiry is one hour. */
export const EMAIL_CODE_TTL_SECONDS = 3600;
/** Supabase refuses a new code for the same address within this window. */
export const EMAIL_CODE_RESEND_SECONDS = 60;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^\d{6,10}$/;

/** Trims and lowercases an address; null when it is not a whole address. */
export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return EMAIL.test(email) ? email : null;
}

/** Digits only, so a pasted "123 456" still works. */
export function normalizeCode(input: string): string {
  return input.replace(/\D/g, '');
}

/** Seconds left before another code may be asked for; 0 when it may. */
export function resendWaitSeconds(sentAt: number, now: number): number {
  const left = EMAIL_CODE_RESEND_SECONDS - Math.floor((now - sentAt) / 1000);
  return Math.max(0, Math.min(EMAIL_CODE_RESEND_SECONDS, left));
}

type AuthError = { code?: string; status?: number; message?: string } | null;

function isRateLimit(error: NonNullable<AuthError>): boolean {
  return (
    error.status === 429 ||
    error.code === 'over_email_send_rate_limit' ||
    error.code === 'over_request_rate_limit'
  );
}

/**
 * Sends a code to the address. Returns the normalized address and when it was
 * sent, which the screen keeps for the resend countdown and for telling an
 * expired code from a wrong one.
 */
export async function requestEmailCode(
  client: Client,
  input: string,
  now: () => number = Date.now,
): Promise<Result<{ email: string; sentAt: number }>> {
  const email = normalizeEmail(input);
  if (!email) return err('invalid_email');
  try {
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true },
    });
    if (error) return err(isRateLimit(error) ? 'rate_limited' : 'email_code_failed');
    return ok({ email, sentAt: now() });
  } catch {
    return err('network');
  }
}

/** Checks the code. A correct code leaves a session on the client. */
export async function verifyEmailCode(
  client: Client,
  email: string,
  input: string,
  sentAt: number,
  now: () => number = Date.now,
): Promise<Result<null>> {
  const token = normalizeCode(input);
  if (!CODE.test(token)) return err('code_wrong');
  try {
    const { error } = await client.auth.verifyOtp({ email, token, type: 'email' });
    if (!error) return ok(null);
    if (isRateLimit(error)) return err('rate_limited');
    if (error.code === 'otp_expired' || error.status === 403) {
      const expired = now() - sentAt >= EMAIL_CODE_TTL_SECONDS * 1000;
      return err(expired ? 'code_expired' : 'code_wrong');
    }
    return err('sign_in_failed');
  } catch {
    return err('network');
  }
}
