// The caller's own member profile (K36): read it, check a draft, save changes.
// The server checks everything again; this file gives the form its errors and
// sends only the fields that changed.
import { err, ok, type Client, type Result } from '@kv/kernel';

import { KV_LEVELS, type KvLevel } from './levels';
import { isProfession, type Profession } from './professions';

/** Languages a member can say they use, as ISO 639 codes (lou is Kouri-Vini). */
export const SPOKEN_LANGUAGES = ['lou', 'fr', 'en', 'es'] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];

export const PROFILE_LIMITS = {
  name: 60,
  bio: 500,
  place: 80,
  languages: 10,
  professions: 3,
} as const;

export type MyProfile = {
  actorId: string;
  displayName: string | null;
  avatarMediaId: string | null;
  bio: string | null;
  place: string | null;
  languages: string[];
  kvLevel: KvLevel | null;
  professions: Profession[];
  /** The sign-up step was finished or skipped. */
  setupDone: boolean;
};

/** What the form edits. Empty text means "not said". */
export type ProfileDraft = {
  displayName: string;
  bio: string;
  place: string;
  languages: string[];
  kvLevel: KvLevel | null;
  professions: Profession[];
  avatarMediaId: string | null;
};

export type ProfileField = 'displayName' | 'bio' | 'place' | 'languages';
/** Field errors as catalog codes: `required` or `too_long`. */
export type ProfileErrors = Partial<Record<ProfileField, 'required' | 'too_long'>>;

const isLevel = (v: unknown): v is KvLevel => KV_LEVELS.includes(v as KvLevel);

export function draftOf(profile: MyProfile | null): ProfileDraft {
  return {
    displayName: profile?.displayName ?? '',
    bio: profile?.bio ?? '',
    place: profile?.place ?? '',
    languages: profile?.languages ?? [],
    kvLevel: profile?.kvLevel ?? null,
    professions: profile?.professions ?? [],
    avatarMediaId: profile?.avatarMediaId ?? null,
  };
}

/** Counts characters as people see them, so an accented letter counts once. */
const length = (s: string) => Array.from(s.trim().normalize('NFC')).length;

export function validateProfile(draft: ProfileDraft): ProfileErrors {
  const errors: ProfileErrors = {};
  if (length(draft.displayName) === 0) errors.displayName = 'required';
  else if (length(draft.displayName) > PROFILE_LIMITS.name) errors.displayName = 'too_long';
  if (length(draft.bio) > PROFILE_LIMITS.bio) errors.bio = 'too_long';
  if (length(draft.place) > PROFILE_LIMITS.place) errors.place = 'too_long';
  if (draft.languages.length > PROFILE_LIMITS.languages) errors.languages = 'too_long';
  return errors;
}

type Patch = {
  display_name?: string;
  bio?: string | null;
  place?: string | null;
  languages?: string[];
  kv_level?: KvLevel | null;
  professions?: Profession[];
  avatar_media_id?: string | null;
};

const text = (s: string) => (s.trim() === '' ? null : s.trim());
const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** Only the fields that differ from `before`. */
export function profilePatch(before: MyProfile | null, draft: ProfileDraft): Patch {
  const was = draftOf(before);
  const patch: Patch = {};
  if (draft.displayName.trim() !== was.displayName.trim()) {
    patch.display_name = draft.displayName.trim();
  }
  if (text(draft.bio) !== text(was.bio)) patch.bio = text(draft.bio);
  if (text(draft.place) !== text(was.place)) patch.place = text(draft.place);
  if (!sameSet(draft.languages, was.languages)) patch.languages = [...new Set(draft.languages)];
  if (draft.kvLevel !== was.kvLevel) patch.kv_level = draft.kvLevel;
  if (!sameSet(draft.professions, was.professions)) patch.professions = draft.professions;
  if (draft.avatarMediaId !== was.avatarMediaId) patch.avatar_media_id = draft.avatarMediaId;
  return patch;
}

/** The caller's member profile; `not_found` for an account that may not take part. */
export async function getMyProfile(client: Client): Promise<Result<MyProfile>> {
  const res = await client.view('my_profile');
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.actor_id) return err('not_found');
  return ok({
    actorId: row.actor_id,
    displayName: row.display_name,
    avatarMediaId: row.avatar_media_id,
    bio: row.bio,
    place: row.place,
    languages: row.languages ?? [],
    kvLevel: isLevel(row.kv_level) ? row.kv_level : null,
    professions: (row.professions ?? []).filter(isProfession),
    setupDone: row.setup_done ?? false,
  });
}

/**
 * Saves a draft. Checks it first (`invalid` with the field errors), sends only
 * what changed, and returns the profile as saved. Also finishes the sign-up step.
 */
export async function updateMyProfile(
  client: Client,
  before: MyProfile | null,
  draft: ProfileDraft,
): Promise<Result<MyProfile>> {
  const errors = validateProfile(draft);
  if (Object.keys(errors).length > 0) return err('invalid', { fields: errors });
  const res = await client.rpc('update_my_profile', { patch: profilePatch(before, draft) });
  if (!res.ok) return res;
  return getMyProfile(client);
}

/** Finishes the sign-up step without changing the profile. */
export async function skipProfileSetup(client: Client): Promise<Result<null>> {
  const res = await client.rpc('update_my_profile', { patch: {} });
  return res.ok ? ok(null) : res;
}
