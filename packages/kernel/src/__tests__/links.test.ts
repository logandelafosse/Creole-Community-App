import {
  buildShareLink,
  LINK_DOMAIN,
  parseLink,
  SHARE_LINKS_ON,
  shareOnWeb,
  webLink,
  type LinkKind,
} from '../index';
import { readLinkDomain } from '../links';

const ID = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
const KINDS: [LinkKind, string][] = [
  ['post', '/post'],
  ['event', '/event'],
  ['group', '/group'],
  ['actor', '/actor'],
];

describe('share links', () => {
  test('the link domain is one config value, links.nouzot.app unless EXPO_PUBLIC_LINK_DOMAIN overrides it', () => {
    // EXPO_PUBLIC_LINK_DOMAIN is unset in tests.
    expect(LINK_DOMAIN).toBe('links.nouzot.app');
    expect(buildShareLink('post', ID)).toBe(`https://links.nouzot.app/p/${ID}`);
  });

  // Change this with the switch, in the PR that brings the link site (docs/integrations.md).
  test('Share is off until the link site answers', () => {
    expect(SHARE_LINKS_ON).toBe(false);
  });

  test('a configured link domain is used only when it is a bare host name', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(readLinkDomain(' Links.Creole.Example ', true)).toBe('links.creole.example');
    expect(readLinkDomain(undefined, true)).toBe('links.nouzot.app');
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
      expect(readLinkDomain(bad, true)).toBe('links.nouzot.app');
    }
    expect(warn).toHaveBeenCalledTimes(8);
    // Outside development it falls back without a word.
    expect(readLinkDomain('https://links.creole.example', false)).toBe('links.nouzot.app');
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
    expect(buildShareLink('group', upper)).toBe(`https://links.nouzot.app/g/${ID}`);
    expect(parseLink(`https://LINKS.nouzot.app/g/${upper}`)?.id).toBe(ID);
  });

  test('a bad kind or id cannot be built', () => {
    expect(() => buildShareLink('post', 'nope')).toThrow();
    expect(() => buildShareLink('page' as LinkKind, ID)).toThrow();
  });

  test("the app's own scheme takes the same forms", () => {
    const route = { kind: 'event', id: ID, path: `/event/${ID}` };
    expect(parseLink(`nouzot://e/${ID}`, 'nouzot')).toEqual(route);
    expect(parseLink(`nouzot:///e/${ID}`, 'nouzot')).toEqual(route);
    expect(parseLink(`nouzot-dev://e/${ID}`, 'nouzot-dev')).toEqual(route);
    // Another app's scheme, or none known.
    expect(parseLink(`nouzot://e/${ID}`, 'nouzot-dev')).toBeNull();
    expect(parseLink(`nouzot://e/${ID}`)).toBeNull();
    // Sign-in's return address is not a share link.
    expect(parseLink('nouzot://auth/callback', 'nouzot')).toBeNull();
  });

  test('a trailing slash, query or fragment still opens the route', () => {
    const route = { kind: 'post', id: ID, path: `/post/${ID}` };
    expect(parseLink(`https://links.nouzot.app/p/${ID}/`)).toEqual(route);
    expect(parseLink(`https://links.nouzot.app/p/${ID}?fbclid=abc`)).toEqual(route);
    expect(parseLink(`https://links.nouzot.app/p/${ID}#top`)).toEqual(route);
  });

  test.each([
    ['another host', `https://example.org/p/${ID}`],
    ['a look-alike host', `https://links.nouzot.app.evil.test/p/${ID}`],
    ['a subdomain', `https://www.links.nouzot.app/p/${ID}`],
    ['http', `http://links.nouzot.app/p/${ID}`],
    ['a port', `https://links.nouzot.app:8443/p/${ID}`],
    ['credentials', `https://me@links.nouzot.app/p/${ID}`],
    ['a bad id', 'https://links.nouzot.app/p/123'],
    ['no id', 'https://links.nouzot.app/p/'],
    ['an unknown letter', `https://links.nouzot.app/x/${ID}`],
    ['an extra path', `https://links.nouzot.app/p/${ID}/comments`],
    ['a deeper path', `https://links.nouzot.app/s/p/${ID}`],
    ['the site root', 'https://links.nouzot.app/'],
    ['not a link', 'post 123'],
    ['an empty string', ''],
    ['a prototype key, constructor', `https://links.nouzot.app/constructor/${ID}`],
    ['a prototype key, __proto__', `https://links.nouzot.app/__proto__/${ID}`],
    ['a prototype key, toString', `https://links.nouzot.app/toString/${ID}`],
    ['a prototype key, hasOwnProperty', `https://links.nouzot.app/hasOwnProperty/${ID}`],
    ['an app-scheme constructor', `nouzot://constructor/${ID}`],
    ['an app-scheme __proto__', `nouzot://__proto__/${ID}`],
    ['an app-scheme toString', `nouzot:///toString/${ID}`],
    ['an app-scheme hasOwnProperty', `nouzot://hasOwnProperty/${ID}`],
    ['a doubled first slash', `https://links.nouzot.app//p/${ID}`],
    ['an empty segment before the id', `https://links.nouzot.app/p//${ID}`],
    ['a dot segment', `https://links.nouzot.app/./p/${ID}`],
    ['an encoded slash after the id', `https://links.nouzot.app/p/${ID}%2F..`],
    ['a backslash-at authority', `https://evil.test\\@links.nouzot.app/p/${ID}`],
    ['a host with a trailing dot', `https://links.nouzot.app./p/${ID}`],
    ['an explicit :443', `https://links.nouzot.app:443/p/${ID}`],
    ['an upper-case letter', `https://links.nouzot.app/P/${ID}`],
    ['app-scheme credentials', `nouzot://u@p/${ID}`],
    ['an app-scheme port', `nouzot://p:80/${ID}`],
  ])('%s is not a share link', (_, url) => {
    expect(parseLink(url, 'nouzot')).toBeNull();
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

describe('webLink', () => {
  test.each([
    ['https://example.com/A?b=C#D', 'example.com', 'https://example.com/A?b=C#D'],
    ['https://WWW.Example.COM/A', 'www.example.com', 'https://www.example.com/A'],
    ['HTTPS://Example.com:8080/', 'example.com', 'HTTPS://example.com:8080/'],
    ['https://my_page.example/', 'my_page.example', 'https://my_page.example/'],
    ['https://[2001:DB8::1]:8080/a', '[2001:db8::1]', 'https://[2001:db8::1]:8080/a'],
    ['https://a%2Eexampl%45/x', 'a.example', 'https://a.example/x'],
    ['https://caf\u00c9.example/', 'caf%C3%A9.example', 'https://caf%C3%A9.example/'],
    ['https://caf%C3%89.example/', 'caf%C3%A9.example', 'https://caf%C3%A9.example/'],
    // A fraction slash, a dot of another script and a mark with no width.
    ['https://a.example\u2044b.example', 'a.example%E2%81%84b.example'],
    ['https://a.example\u3002b.example', 'a.example%E3%80%82b.example'],
    ['https://a\u200b.example', 'a%E2%80%8B.example'],
    ['https://a.example%2Fb.example', 'a.example%2Fb.example'],
    ['https://a.example%40b.example', 'a.example%40b.example'],
    ['https://a.example%3A80', 'a.example%3A80'],
    ['https://a:b.example', 'a%3Ab.example'],
    ['https://a(b)*.example', 'a%28b%29%2A.example'],
    ['https://a%zz.example', 'a%25zz.example'],
  ])('%s shows the host that opens, %s', (url, site, href = `https://${site}`) => {
    expect(webLink(url)).toEqual({ href, site });
  });

  // The URL standard reads the name as its own host, or as no host at all.
  test.each([
    'https://WWW.Example.COM/A',
    'https://my_page.example/',
    'https://[2001:DB8::1]:8080/a',
    'https://a%2Eexampl%45/x',
    'https://caf\u00c9.example/',
    'https://a.example\u2044b.example',
    'https://a.example\u3002b.example',
    'https://a\u200b.example',
    'https://a.example%2Fb.example',
    'https://a.example%40b.example',
    'https://a.example%3A80',
    'https://a:b.example',
    'https://a(b)*.example',
    'https://a%zz.example',
  ])('%s opens where the URL standard takes it', (url) => {
    const hostOf = (link: string) => {
      try {
        return new URL(link).host;
      } catch {
        return null;
      }
    };
    expect(hostOf('https://caf\u00c9.example')).toBe('xn--caf-dma.example');
    expect(hostOf(webLink(url)!.href)).toBe(hostOf(url));
  });

  test('half of a character pair names no site', () => {
    expect(webLink('https://a\ud800.example')).toBeNull();
  });
});
