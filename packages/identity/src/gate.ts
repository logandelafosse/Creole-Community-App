// Where an account stands at the gate. The database owns every transition
// (identity.advance); the client reads the state, decides which screen shows
// it, and saves the UI language to the account.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { isUiLanguage, type UiLanguage } from '@kv/localization';

export const ACCESS_STATES = [
  'pending_age',
  'pending_invite',
  'pending_approval',
  'pending_rules',
  'active',
  'suspended',
  'deletion_pending',
  'age_ineligible',
] as const;

export type AccessState = (typeof ACCESS_STATES)[number];

export type Gate = {
  state: AccessState;
  /** The rules version still to accept, or null when nothing is due. */
  rulesVersionDue: number | null;
  /** The UI language saved to the account, or null when none is saved yet. */
  uiLanguage: UiLanguage | null;
  /** While a deletion is pending: when the account will be purged (ISO time). */
  purgeAt?: string;
};

export function isAccessState(value: unknown): value is AccessState {
  return typeof value === 'string' && (ACCESS_STATES as readonly string[]).includes(value);
}

/** True when the account may post, comment and message: active, with the current rules accepted. */
export function isParticipant(gate: Pick<Gate, 'state' | 'rulesVersionDue'>): boolean {
  return gate.state === 'active' && gate.rulesVersionDue === null;
}

export async function getGate(client: Client): Promise<Result<Gate>> {
  const res = await client.rpc('get_gate', {});
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row) return err('not_found');
  if (!isAccessState(row.state)) return err('unknown');
  return ok({
    state: row.state,
    rulesVersionDue: row.rules_version_due ?? null,
    uiLanguage: isUiLanguage(row.ui_language) ? row.ui_language : null,
    ...(row.purge_at ? { purgeAt: row.purge_at } : {}),
  });
}

/** Saves the UI language to the account, so another phone restores it at sign-in. */
export async function saveUiLanguage(client: Client, lang: UiLanguage): Promise<Result<null>> {
  const res = await client.rpc('save_ui_language', { lang });
  return res.ok ? ok(null) : res;
}

/** The day `touchActiveDay` records: the database's `identity.day_time_zone`, not the phone's. */
export function communityDay(now: number): string {
  return new Date(now).toLocaleDateString('en-US', { timeZone: 'America/Chicago' });
}

/** Records today as an active day. Call when a member opens the app; true when today was new. */
export async function touchActiveDay(client: Client): Promise<Result<boolean>> {
  return client.rpc('touch_active_day', {});
}

// ── Which screen the gate shows ───────────────────────────────────────────────

/**
 * A gate screen. `/rules?again=1` asks a member to accept a new rules version;
 * `/deletion` lets an account whose deletion is pending cancel it or sign out.
 */
export type GateStep =
  | '/language'
  | '/sign-in'
  | '/age'
  | '/invite'
  | '/approval'
  | '/rules'
  | '/rules?again=1'
  | '/closed'
  | '/deletion';

export type GateInput = {
  /** A language has been chosen on this device (the first screen). */
  languageChosen: boolean;
  /** The gate of the signed-in account, or null when signed out. */
  gate: Gate | null;
};

/**
 * The gate screen an account has to see next, or 'app' when it may use the
 * app. Order: language, sign-in, age, invite or approval, rules, then the app.
 * A suspended account goes into the app too, and the server decides what it
 * may do there: no reading or writing, but block, mute, unfollow, leave, and
 * delete its own posts and comments (0122). An account whose deletion is
 * pending sees only its deletion screen, until it cancels or the purge comes.
 */
export function nextGateStep({ languageChosen, gate }: GateInput): GateStep | 'app' {
  if (!gate) return languageChosen ? '/sign-in' : '/language';
  switch (gate.state) {
    case 'pending_age':
      return '/age';
    case 'pending_invite':
      return '/invite';
    case 'pending_approval':
      return '/approval';
    case 'pending_rules':
      return '/rules';
    case 'age_ineligible':
      return '/closed';
    case 'deletion_pending':
      return '/deletion';
    case 'active':
    case 'suspended':
      return gate.rulesVersionDue === null ? 'app' : '/rules?again=1';
  }
}

/** Gate screens anyone signed out may visit, whatever step is next. */
export const SIGNED_OUT_STEPS: readonly GateStep[] = ['/language', '/sign-in', '/closed'];

// ── Session changes ─────────────────────────────────────────────────────────────

/**
 * Calls `listener` each time this phone signs in or out: true with the signed-in
 * account's id, or false with null. Returns the unsubscribe.
 */
export function watchSession(
  client: Client,
  listener: (signedIn: boolean, account: string | null) => void,
): () => void {
  const { data } = client.auth.onAuthStateChange((_event, session) =>
    listener(session !== null, session?.user?.id ?? null),
  );
  return () => data.subscription.unsubscribe();
}
