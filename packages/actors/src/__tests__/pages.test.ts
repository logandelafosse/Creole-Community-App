import { err, ok, type Client } from '@kv/kernel';

import {
  listOrganizations,
  listOrganizationTypes,
  pageDraftOf,
  pagePatch,
  updatePage,
  validatePage,
  type Actor,
} from '../index';

const page: Actor = {
  id: 'p1',
  kind: 'page',
  name: 'Café Kréyòl',
  avatarMediaId: null,
  bio: null,
  place: null,
  languages: [],
  kvLevel: null,
  professions: [],
  description: 'Coffee',
  organizationType: 'food',
  contact: { email: 'hi@example.org' },
  links: ['https://example.org'],
  hours: { mon: '8-5' },
  claimed: true,
};

const row = {
  actor_id: 'p1',
  name: 'Café Kréyòl',
  description: null,
  organization_type: 'food',
  claimed: false,
  following: true,
  next_cursor: null,
};

function fake(rpc: (name: string) => unknown, rows: unknown[] = []) {
  const client = {
    rpc: jest.fn(async (name: string) => rpc(name)),
    view: jest.fn(async () => ok(rows)),
  };
  return { client: client as unknown as Client, rpc: client.rpc };
}

describe('listOrganizations', () => {
  it('sends only the filters given and reads the cursor off the last row', async () => {
    const { client, rpc } = fake(() =>
      ok([row, { ...row, actor_id: null }, { ...row, actor_id: 'p2', next_cursor: 'p2' }]),
    );
    const res = await listOrganizations(client, { type: 'food', search: '  café ' }, 'c1');
    expect(rpc).toHaveBeenCalledWith('list_organizations', {
      type: 'food',
      search: 'café',
      cursor: 'c1',
    });
    expect(res.ok && res.value.items.map((o) => o.id)).toEqual(['p1', 'p2']);
    expect(res.ok && res.value.items[0]).toMatchObject({ following: true, claimed: false });
    expect(res.ok && res.value.next).toBe('p2');

    await listOrganizations(client, { type: null, search: ' ' });
    expect(rpc).toHaveBeenLastCalledWith('list_organizations', {});
  });

  it('passes on an error', async () => {
    const { client } = fake(() => err('network'));
    await expect(listOrganizations(client, {})).resolves.toEqual(err('network'));
  });
});

test('listOrganizationTypes orders the codes', async () => {
  const { client } = fake(
    () => null,
    [
      { code: 'music', sort: 4 },
      { code: 'cultural', sort: 1 },
    ],
  );
  await expect(listOrganizationTypes(client)).resolves.toEqual(ok(['cultural', 'music']));
});

describe('validatePage', () => {
  it('needs a name and well-formed contact, links and hours', () => {
    const draft = pageDraftOf(page);
    expect(validatePage(draft)).toEqual({});
    expect(
      validatePage({
        ...draft,
        name: ' ',
        contact: { ...draft.contact, email: 'nope', website: 'example.org' },
        links: 'https://ok.org\njavascript:alert(1)',
        hours: { ...draft.hours, sun: 'x'.repeat(61) },
      }),
    ).toEqual({
      name: 'required',
      email: 'invalid',
      website: 'invalid',
      links: 'invalid',
      sun: 'too_long',
    });
    const many = Array.from({ length: 11 }, (_, i) => `https://e.org/${i}`).join('\n');
    expect(validatePage({ ...draft, links: many }).links).toBe('too_many');
    const long = `https://e.org/${'x'.repeat(487)}`;
    expect(validatePage({ ...draft, links: long }).links).toBe('too_long');
    expect(validatePage({ ...draft, links: long.slice(0, 500) })).toEqual({});
  });

  it('counts the characters it sends, as the server does', () => {
    const draft = pageDraftOf(page);
    const hours = { ...draft.hours, mon: ` ${'x'.repeat(60)} ` };
    expect(validatePage({ ...draft, hours })).toEqual({});
    // A decomposed accent is two characters to the server, so it is two here.
    const address = 'e\u0301'.repeat(100);
    expect(validatePage({ ...draft, contact: { ...draft.contact, address } })).toEqual({});
    const over = { ...draft.contact, address: `${address}x` };
    expect(validatePage({ ...draft, contact: over }).address).toBe('too_long');
  });
});

describe('pagePatch', () => {
  it('sends only what changed, with blanks left out or cleared', () => {
    const draft = pageDraftOf(page);
    expect(pagePatch(page, draft)).toEqual({});
    expect(
      pagePatch(page, {
        ...draft,
        description: ' ',
        contact: { ...draft.contact, phone: ' 337 555 0100 ' },
        links: '\nhttps://example.org\n\nhttps://example.org/menu ',
        hours: { ...draft.hours, mon: '' },
      }),
    ).toEqual({
      description: null,
      contact: { email: 'hi@example.org', phone: '337 555 0100' },
      links: ['https://example.org', 'https://example.org/menu'],
      hours: {},
    });
  });
});

describe('updatePage', () => {
  it('refuses an invalid draft without calling the server', async () => {
    const { client, rpc } = fake(() => ok(null));
    const res = await updatePage(client, page, { ...pageDraftOf(page), name: '' });
    expect(res).toEqual(err('invalid', { fields: { name: 'required' } }));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('saves the change and reads the page again', async () => {
    const saved = { ...row, kind: 'page', name: 'New name', contact: {}, links: [], hours: {} };
    const { client, rpc } = fake(() => ok(null), [saved]);
    const res = await updatePage(client, page, { ...pageDraftOf(page), name: 'New name' });
    expect(rpc).toHaveBeenCalledWith('update_page', { page: 'p1', patch: { name: 'New name' } });
    expect(res.ok && res.value.name).toBe('New name');
  });

  it('passes on a refusal', async () => {
    const { client } = fake(() => err('forbidden'));
    await expect(updatePage(client, page, pageDraftOf(page))).resolves.toEqual(err('forbidden'));
  });
});
