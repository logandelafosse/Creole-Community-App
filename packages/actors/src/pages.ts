// Pages (K80): the directory of organizations, and the parts of a page.
import { ok, type Client, type Result } from '@kv/kernel';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
export const CONTACT_FIELDS = ['email', 'phone', 'website', 'address'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** A page as the directory lists it. */
export type OrganizationCard = {
  id: string;
  name: string;
  description: string | null;
  organizationType: string;
  claimed: boolean;
  following: boolean;
};

/** A page of the directory; `next` reads the page after it. */
export type Organizations = { items: OrganizationCard[]; next: string | null };

/** Organization type codes, in the order the server lists them. */
export async function listOrganizationTypes(client: Client): Promise<Result<string[]>> {
  const res = await client.view('organization_types');
  if (!res.ok) return res;
  return ok([...res.value].sort((a, b) => a.sort - b.sort).map((r) => r.code));
}

/** Active pages with a type, by name; `type` filters and `search` matches the name. */
export async function listOrganizations(
  client: Client,
  filter: { type?: string | null; search?: string },
  cursor?: string | null,
): Promise<Result<Organizations>> {
  const search = filter.search?.trim();
  const res = await client.rpc('list_organizations', {
    ...(filter.type ? { type: filter.type } : {}),
    ...(search ? { search } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const items = res.value.flatMap((r) =>
    r.actor_id && r.name && r.organization_type
      ? [
          {
            id: r.actor_id,
            name: r.name,
            description: r.description,
            organizationType: r.organization_type,
            claimed: r.claimed ?? false,
            following: r.following ?? false,
          },
        ]
      : [],
  );
  return ok({ items, next: res.value[res.value.length - 1]?.next_cursor ?? null });
}
