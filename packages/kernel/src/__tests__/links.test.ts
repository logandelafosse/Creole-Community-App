import { buildShareLink, LINK_DOMAIN, parseLink, shareOnWeb, type LinkKind } from '../index';
import { readLinkDomain } from '../links';

const ID = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
const KINDS: [LinkKind, string][] = [
  ['post', '/post'],
  ['event', '/event'],
  ['group', '/group'],
  ['actor', '/actor'],
];

describe('share links', () => {
  test('the link domain is one config value, a placeholder until the owner picks one', () => {
    // EXPO_PUBLIC_LINK_DOMAIN is unset in tests.
    expect(LINK_DOMAIN).toBe('links.example.com');
    expect(buildShareLink('post', ID)).toBe(`https://links.example.com/p/${ID}`);
  });

  test('a configured link domain is used only when it is a bare host name', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(readLinkDomain(' Links.Creole.Example ', true)).toBe('links.creole.example');
    expect(readLinkDomain(undefined, true)).toBe('links.example.com');
    expect(warn).not.toHaveBeenCalled();
    for (const bad of [
      '',
      '  ',
      'https://links.creole.example',
      'links.creole.example/',
      'links.creole.example/p',
      'links.creole.example:443',
      'me@links.creole.example',
      'links.creole.example.',
    ]) {
      expect(readLinkDomain(bad, true)).toBe('links.example.com');
    }
    expect(warn).toHaveBeenCalledTimes(8);
    // Outside development it falls back without a word.
    expect(readLinkDomain('https://links.creole.example', false)).toBe('links.example.com');
    expect(warn).toHaveBeenCalledTimes(8);
    warn.mockRestore();
  });

  test.each(KINDS)('round trip: a %s link opens its route', (kind, route) => {
    const link = buildShareLink(kind, ID);
    expect(link.startsWith(`https://${LINK_DOMAIN}/`)).toBe(true);
    expect(parseLink(link)).toEqual({ kind, id: ID, path: `${route}/${ID}` });
  });

  test('ids are kept in lower case', () => {
    const upper = ID.toUpperCase();
    expect(buildShareLink('group', upper)).toBe(`https://links.example.com/g/${ID}`);
    expect(parseLink(`https://LINKS.example.com/g/${upper}`)?.id).toBe(ID);
  });

  test('a bad kind or id cannot be built', () => {
    expect(() => buildShareLink('post', 'nope')).toThrow();
    expect(() => buildShareLink('page' as LinkKind, ID)).toThrow();
  });

  test("the app's own scheme takes the same forms", () => {
    const route = { kind: 'event', id: ID, path: `/event/${ID}` };
    expect(parseLink(`creolecommunity://e/${ID}`, 'creolecommunity')).toEqual(route);
    expect(parseLink(`creolecommunity:///e/${ID}`, 'creolecommunity')).toEqual(route);
    expect(parseLink(`creolecommunity-dev://e/${ID}`, 'creolecommunity-dev')).toEqual(route);
    // Another app's scheme, or none known.
    expect(parseLink(`creolecommunity://e/${ID}`, 'creolecommunity-dev')).toBeNull();
    expect(parseLink(`creolecommunity://e/${ID}`)).toBeNull();
    // Sign-in's return address is not a share link.
    expect(parseLink('creolecommunity://auth/callback', 'creolecommunity')).toBeNull();
  });

  test('a trailing slash, query or fragment still opens the route', () => {
    const route = { kind: 'post', id: ID, path: `/post/${ID}` };
    expect(parseLink(`https://links.example.com/p/${ID}/`)).toEqual(route);
    expect(parseLink(`https://links.example.com/p/${ID}?fbclid=abc`)).toEqual(route);
    expect(parseLink(`https://links.example.com/p/${ID}#top`)).toEqual(route);
  });

  test.each([
    ['another host', `https://example.org/p/${ID}`],
    ['a look-alike host', `https://links.example.com.evil.test/p/${ID}`],
    ['a subdomain', `https://www.links.example.com/p/${ID}`],
    ['http', `http://links.example.com/p/${ID}`],
    ['a port', `https://links.example.com:8443/p/${ID}`],
    ['credentials', `https://me@links.example.com/p/${ID}`],
    ['a bad id', 'https://links.example.com/p/123'],
    ['no id', 'https://links.example.com/p/'],
    ['an unknown letter', `https://links.example.com/x/${ID}`],
    ['an extra path', `https://links.example.com/p/${ID}/comments`],
    ['a deeper path', `https://links.example.com/s/p/${ID}`],
    ['the site root', 'https://links.example.com/'],
    ['not a link', 'post 123'],
    ['an empty string', ''],
    ['a prototype key, constructor', `https://links.example.com/constructor/${ID}`],
    ['a prototype key, __proto__', `https://links.example.com/__proto__/${ID}`],
    ['a prototype key, toString', `https://links.example.com/toString/${ID}`],
    ['a prototype key, hasOwnProperty', `https://links.example.com/hasOwnProperty/${ID}`],
    ['an app-scheme constructor', `creolecommunity://constructor/${ID}`],
    ['an app-scheme __proto__', `creolecommunity://__proto__/${ID}`],
    ['an app-scheme toString', `creolecommunity:///toString/${ID}`],
    ['an app-scheme hasOwnProperty', `creolecommunity://hasOwnProperty/${ID}`],
    ['a doubled first slash', `https://links.example.com//p/${ID}`],
    ['an empty segment before the id', `https://links.example.com/p//${ID}`],
    ['a dot segment', `https://links.example.com/./p/${ID}`],
    ['an encoded slash after the id', `https://links.example.com/p/${ID}%2F..`],
    ['a backslash-at authority', `https://evil.test\\@links.example.com/p/${ID}`],
    ['a host with a trailing dot', `https://links.example.com./p/${ID}`],
    ['an explicit :443', `https://links.example.com:443/p/${ID}`],
    ['an upper-case letter', `https://links.example.com/P/${ID}`],
    ['app-scheme credentials', `creolecommunity://u@p/${ID}`],
    ['an app-scheme port', `creolecommunity://p:80/${ID}`],
  ])('%s is not a share link', (_, url) => {
    expect(parseLink(url, 'creolecommunity')).toBeNull();
  });
});

describe('sharing on the web', () => {
  const url = buildShareLink('post', ID);

  test("uses the browser's share sheet when there is one", async () => {
    const share = jest.fn(async () => undefined);
    const writeText = jest.fn(async () => undefined);
    await expect(shareOnWeb(url, { share, clipboard: { writeText } })).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith({ url });
    expect(writeText).not.toHaveBeenCalled();
  });

  test('closing the sheet is not an error', async () => {
    const abort = Object.assign(new Error('closed'), { name: 'AbortError' });
    const share = jest.fn(async () => Promise.reject(abort));
    await expect(shareOnWeb(url, { share })).resolves.toBe('dismissed');
  });

  test('copies the link without a share sheet, or when the sheet fails', async () => {
    const writeText = jest.fn(async () => undefined);
    await expect(shareOnWeb(url, { clipboard: { writeText } })).resolves.toBe('copied');
    const share = jest.fn(async () => Promise.reject(new Error('not allowed')));
    await expect(shareOnWeb(url, { share, clipboard: { writeText } })).resolves.toBe('copied');
    expect(writeText).toHaveBeenCalledWith(url);
  });

  test('fails when the browser can neither share nor copy', async () => {
    await expect(shareOnWeb(url, {})).rejects.toThrow();
  });
});
