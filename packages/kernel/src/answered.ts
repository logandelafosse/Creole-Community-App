// What a call to the server came to, for whoever counts how well the app works
// (apps/mobile/src/stories.ts). It stays in the app: nothing here is sent.
import { thrownCode } from './result';

export type Answered = {
  /** The RPC's name, `upload`, or for signing in `otp`, `verify` or `token`. */
  call: string;
  /** null when it worked. */
  code: string | null;
  /** From the request to its whole answer. */
  ms: number;
  /** An RPC's arguments and what it gave back; an upload's path. */
  args?: unknown;
  value?: unknown;
};

export type OnAnswer = (answered: Answered) => void;

/** Asks for a code, checks one, or trades a Google or Apple sign-in for a session. Not a renewal. */
const SIGN_IN =
  /\/auth\/v1\/(?:(otp|verify)(?:\?|$)|(token)\?(?:.*&)?grant_type=(?:pkce|id_token)\b)/;

function signInCode(call: string, status: number): string | null {
  if (status < 400) return null;
  if (status === 429) return 'rate_limited';
  // Supabase's answer to a wrong or an old code (packages/identity/src/emailCode.ts).
  return call === 'verify' && status === 403 ? 'code_wrong' : 'sign_in_failed';
}

/**
 * fetch that tells `onAnswer` how each sign-in call ended. Supabase's own client makes
 * those, from several places, so they are read here and not where each one is asked for.
 */
export function watchSignIn(base: typeof fetch, onAnswer: OnAnswer): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
    const match = SIGN_IN.exec(url);
    const call = match?.[1] ?? match?.[2];
    if (!call) return base(input, init);
    const from = Date.now();
    const tell = (code: string | null) => onAnswer({ call, code, ms: Date.now() - from });
    try {
      const res = await base(input, init);
      tell(signInCode(call, res.status));
      return res;
    } catch (thrown) {
      tell(thrownCode(thrown));
      throw thrown;
    }
  };
}
