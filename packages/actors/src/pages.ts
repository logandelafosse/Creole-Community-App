// Pages (K80): the directory of organizations, and editing a page I manage.
// The server checks everything again; this file gives the form its errors and
// sends only the fields that changed.
import { ok, type Client, type Result } from '@kv/kernel';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
export const CONTACT_FIELDS = ['email', 'phone', 'website', 'address'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

export const PAGE_LIMITS = {
  name: 120,
  description: 2000,
  field: 200,
  hours: 60,
  link: 500,
  links: 10,
};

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

/** The fields of a page the form edits; an Actor of kind page has them. */
export type PageFields = {
  name: string | null;
  description: string | null;
  organizationType: string | null;
  contact: Record<string, string>;
  links: string[];
  hours: Record<string, string>;
};

/** What the edit form holds. Empty text means "not said"; links are one per line. */
export type PageDraft = {
  name: string;
  description: string;
  organizationType: string | null;
  contact: Record<ContactField, string>;
  links: string;
  hours: Record<Day, string>;
};

export type PageField = 'name' | 'description' | 'links' | ContactField | Day;
export type PageErrors = Partial<
  Record<PageField, 'required' | 'too_long' | 'too_many' | 'invalid'>
>;

const fill = <K extends string>(keys: readonly K[], from: Record<string, string>) =>
  Object.fromEntries(keys.map((k) => [k, from[k] ?? ''])) as Record<K, string>;

export function pageDraftOf(page: PageFields): PageDraft {
  return {
    name: page.name ?? '',
    description: page.description ?? '',
    organizationType: page.organizationType,
    contact: fill(CONTACT_FIELDS, page.contact),
    links: page.links.join('\n'),
    hours: fill(DAYS, page.hours),
  };
}

// The characters of a value as sent: pagePatch sends it trimmed, and the server
// counts what it receives.
const length = (s: string) => Array.from(s.trim()).length;
const URL = /^https?:\/\/\S+$/;
const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

export function validatePage(draft: PageDraft): PageErrors {
  const errors: PageErrors = {};
  const tooLong = (field: PageField, value: string, max: number) => {
    if (length(value) > max) errors[field] = 'too_long';
  };
  if (length(draft.name) === 0) errors.name = 'required';
  tooLong('name', draft.name, PAGE_LIMITS.name);
  tooLong('description', draft.description, PAGE_LIMITS.description);
  for (const f of CONTACT_FIELDS) tooLong(f, draft.contact[f], PAGE_LIMITS.field);
  for (const d of DAYS) tooLong(d, draft.hours[d], PAGE_LIMITS.hours);
  const email = draft.contact.email.trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.email = 'invalid';
  const website = draft.contact.website.trim();
  if (website && !URL.test(website)) errors.website = 'invalid';
  const links = lines(draft.links);
  if (links.some((l) => !URL.test(l))) errors.links = 'invalid';
  else if (links.length > PAGE_LIMITS.links) errors.links = 'too_many';
  else if (links.some((l) => length(l) > PAGE_LIMITS.link)) errors.links = 'too_long';
  return errors;
}

export type PagePatch = {
  name?: string;
  description?: string | null;
  organization_type?: string | null;
  contact?: Record<string, string>;
  links?: string[];
  hours?: Record<string, string>;
};

const filled = (from: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(from)
      .map(([k, v]) => [k, v.trim()])
      .filter(([, v]) => v !== ''),
  );
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields that differ from the page as it was read. */
export function pagePatch(before: PageFields, draft: PageDraft): PagePatch {
  const was = pageDraftOf(before);
  const patch: PagePatch = {};
  if (draft.name.trim() !== was.name.trim()) patch.name = draft.name.trim();
  if (draft.description.trim() !== was.description.trim()) {
    patch.description = draft.description.trim() || null;
  }
  if (draft.organizationType !== was.organizationType) {
    patch.organization_type = draft.organizationType;
  }
  const contact = filled(draft.contact);
  if (!same(contact, filled(was.contact))) patch.contact = contact;
  if (!same(lines(draft.links), lines(was.links))) patch.links = lines(draft.links);
  const hours = filled(draft.hours);
  if (!same(hours, filled(was.hours))) patch.hours = hours;
  return patch;
}
