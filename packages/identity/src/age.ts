// The 18+ age gate (K29). The server decides; the client only collects the
// birth month and year and the app store's age signal, and sends both.
import { err, ok, type Client, type Result } from '@kv/kernel';

import { isAccessState, type AccessState } from './gate';

/** What the App Store or Google Play says about the person's age. */
export type StoreAgeSignal = 'adult' | 'minor' | 'unknown';

/** Reads the store's signal. Never throws: anything it cannot tell is 'unknown'. */
export type AgeSignalReader = () => Promise<StoreAgeSignal>;

/** A reader for platforms and builds with no store signal (web, tests). */
export const noStoreSignal: AgeSignalReader = async () => 'unknown';

/**
 * Turns a store age range into a signal. Only an upper bound under 18 says
 * minor; a lower bound of 18 or more says adult; anything else is unknown.
 * (Unsupported iOS versions report a lower bound of 18, which can only ever
 * agree with an adult date, never override one.)
 */
export function signalFromRange(range: {
  lowerBound: number | null;
  upperBound: number | null;
}): StoreAgeSignal {
  if (range.upperBound !== null && range.upperBound < 18) return 'minor';
  if (range.lowerBound !== null && range.lowerBound >= 18) return 'adult';
  return 'unknown';
}

export type BirthMonth = { year: number; month: number };

/** Reads the typed birth year; null unless it is four digits, 1900 or later. The server judges the rest. */
export function parseBirthYear(year: string): number | null {
  const y = /^\d{4}$/.test(year.trim()) ? Number(year.trim()) : NaN;
  return y >= 1900 ? y : null;
}

/**
 * Sends the check. Resolves with the account's next access state:
 * `age_ineligible` means the session should end and the closing screen show.
 */
export async function submitAgeCheck(
  client: Client,
  birth: BirthMonth,
  signal: StoreAgeSignal,
): Promise<Result<AccessState>> {
  const res = await client.rpc('submit_age_check', {
    birth_year: birth.year,
    birth_month: birth.month,
    store_signal: signal,
  });
  if (!res.ok) return res;
  return isAccessState(res.value) ? ok(res.value) : err('unknown');
}
