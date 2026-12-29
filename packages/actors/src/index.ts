// Actors: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Members and pages (K34). The server decides who is visible; this file only
// reads the api views and shapes their rows.
import { err, ok, type Client, type Database, type Result } from '@kv/kernel';

import { KV_LEVELS, type KvLevel } from './levels';
import { isProfession, type Profession } from './professions';
import { pagePatch, validatePage, type PageDraft } from './pages';

export { KV_LEVELS, type KvLevel } from './levels';
export { PROFESSIONS, type Profession } from './professions';
export { listPeople, type People, type PeopleFilter, type PersonCard } from './people';

export type ActorKind = 'member' | 'page';

export type Actor = {
  id: string;
  kind: ActorKind;
  /** Display name for a member, page name for a page; null for a member who hasn't set one. */
  name: string | null;
  avatarMediaId: string | null;
  bio: string | null;
  place: string | null;
  languages: string[];
  kvLevel: KvLevel | null;
  /** What a member does for work; empty for a page. */
  professions: Profession[];
  description: string | null;
  organizationType: string | null;
  contact: Record<string, string>;
  links: string[];
  /** A page's opening hours by day (mon..sun), as its managers wrote them. */
  hours: Record<string, string>;
  claimed: boolean;
};

export type MyActor = Pick<Actor, 'id' | 'kind' | 'name' | 'avatarMediaId'>;

type ActorRow = Database['api']['Views']['actor_view']['Row'];
type MyActorRow = Database['api']['Views']['my_actors']['Row'];

const isKind = (v: unknown): v is ActorKind => v === 'member' || v === 'page';
const isLevel = (v: unknown): v is KvLevel => KV_LEVELS.includes(v as KvLevel);

function textMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
}

export function toActor(row: ActorRow): Actor | null {
  if (!row.actor_id || !isKind(row.kind)) return null;
  return {
    id: row.actor_id,
    kind: row.kind,
    name: row.name,
    avatarMediaId: row.avatar_media_id,
    bio: row.bio,
    place: row.place,
    languages: row.languages ?? [],
    kvLevel: isLevel(row.kv_level) ? row.kv_level : null,
    professions: (row.professions ?? []).filter(isProfession),
    description: row.description,
    organizationType: row.organization_type,
    contact: textMap(row.contact),
    links: row.links ?? [],
    hours: textMap(row.hours),
    claimed: row.claimed ?? false,
  };
}

/** One member or page. `not_found` when it doesn't exist, is inactive, or the caller can't see it. */
export async function getActor(client: Client, id: string): Promise<Result<Actor>> {
  const res = await client.view('actor_view', (q) => q.eq('actor_id', id).limit(1));
  if (!res.ok) return res;
  const actor = res.value[0] ? toActor(res.value[0]) : null;
  return actor ? ok(actor) : err('not_found');
}

/** Who the caller can act as: themselves first, then the pages they manage by name. */
export async function listMyActors(client: Client): Promise<Result<MyActor[]>> {
  const res = await client.view('my_actors');
  if (!res.ok) return res;
  const actors = res.value
    .filter(
      (r): r is MyActorRow & { actor_id: string; kind: ActorKind } =>
        Boolean(r.actor_id) && isKind(r.kind),
    )
    .map((r) => ({ id: r.actor_id, kind: r.kind, name: r.name, avatarMediaId: r.avatar_media_id }));
  actors.sort((a, b) =>
    a.kind !== b.kind ? (a.kind === 'member' ? -1 : 1) : (a.name ?? '').localeCompare(b.name ?? ''),
  );
  return ok(actors);
}

/**
 * Saves a page I manage. Checks the draft first (`invalid` with the field
 * errors), sends only what changed, and returns the page as saved.
 */
export async function updatePage(
  client: Client,
  before: Actor,
  draft: PageDraft,
): Promise<Result<Actor>> {
  const errors = validatePage(draft);
  if (Object.keys(errors).length > 0) return err('invalid', { fields: errors });
  const res = await client.rpc('update_page', { page: before.id, patch: pagePatch(before, draft) });
  if (!res.ok) return res;
  return getActor(client, before.id);
}

export {
  CONTACT_FIELDS,
  DAYS,
  listOrganizations,
  listOrganizationTypes,
  PAGE_LIMITS,
  pageDraftOf,
  pagePatch,
  validatePage,
  type ContactField,
  type Day,
  type OrganizationCard,
  type Organizations,
  type PageDraft,
  type PageErrors,
  type PageField,
} from './pages';

export {
  CLAIM_LIMITS,
  decideClaim,
  getMyClaim,
  listClaims,
  submitClaim,
  validateClaim,
  type ClaimErrors,
  type Claims,
  type ClaimState,
  type MyClaim,
  type PendingClaim,
} from './claims';

export {
  draftOf,
  getMyProfile,
  PROFILE_LIMITS,
  profilePatch,
  skipProfileSetup,
  SPOKEN_LANGUAGES,
  updateMyProfile,
  validateProfile,
  type MyProfile,
  type ProfileDraft,
  type ProfileErrors,
  type ProfileField,
  type SpokenLanguage,
} from './profile';
