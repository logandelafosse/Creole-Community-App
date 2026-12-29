// Finding members by what they do for work. The server lists only members who
// chose a profession, and leaves out whoever the caller may not see.
import { ok, type Client, type Result } from '@kv/kernel';

import { KV_LEVELS, type KvLevel } from './levels';
import { isProfession, type Profession } from './professions';

/** A member as the list shows them. */
export type PersonCard = {
  id: string;
  name: string;
  avatarMediaId: string | null;
  place: string | null;
  languages: string[];
  kvLevel: KvLevel | null;
  professions: Profession[];
};

export type PeopleFilter = {
  profession?: Profession | null;
  /** Part of a name or a place. */
  search?: string;
  /** Only members who say they speak Kouri-Vini. */
  speaksKv?: boolean;
};

/** A page of people; `next` reads the page after it. */
export type People = { items: PersonCard[]; next: string | null };

export async function listPeople(
  client: Client,
  filter: PeopleFilter,
  cursor?: string | null,
): Promise<Result<People>> {
  const search = filter.search?.trim();
  const res = await client.rpc('list_people', {
    ...(filter.profession ? { profession: filter.profession } : {}),
    ...(search ? { search } : {}),
    ...(filter.speaksKv ? { speaks_kv: true } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const items = res.value.flatMap((r) =>
    r.actor_id && r.name
      ? [
          {
            id: r.actor_id,
            name: r.name,
            avatarMediaId: r.avatar_media_id,
            place: r.place,
            languages: r.languages ?? [],
            kvLevel: KV_LEVELS.find((l) => l === r.kv_level) ?? null,
            professions: (r.professions ?? []).filter(isProfession),
          },
        ]
      : [],
  );
  return ok({ items, next: res.value[res.value.length - 1]?.next_cursor ?? null });
}
