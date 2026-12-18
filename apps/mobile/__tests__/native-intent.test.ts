import { buildShareLink, err, ok, type Client } from '@kv/kernel';
import { renderRouter, screen } from 'expo-router/testing-library';

import { redirectSystemPath } from '../app/+native-intent';
import PostScreen from '../app/(app)/post/[id]';

// This build's scheme, as app.config.ts sets it for the development variant.
jest.mock('expo-constants', () => ({ expoConfig: { scheme: 'creolecommunity-dev' } }));

// The post screen's client: the server answers with the row for a post that is gone.
const mockRpc = jest.fn(async (name: string) =>
  name === 'get_post' ? ok([{ post_id: null, unavailable: 'gone' }]) : err('not_found'),
);
const mockClient = { rpc: mockRpc, view: async () => ok([]) } as unknown as Client;
jest.mock('@/session', () => ({ getClient: () => mockClient }));

const ID = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
const open = (path: string) => redirectSystemPath({ path, initial: true });

describe('incoming links', () => {
  test.each([
    ['post', `/post/${ID}`],
    ['event', `/event/${ID}`],
    ['group', `/group/${ID}`],
    ['actor', `/actor/${ID}`],
  ] as const)('a shared %s link opens its screen', (kind, route) => {
    expect(open(buildShareLink(kind, ID))).toBe(route);
  });

  test("the app's own scheme opens the same screens", () => {
    expect(open(`creolecommunity-dev://p/${ID}`)).toBe(`/post/${ID}`);
    expect(open(`creolecommunity-dev:///g/${ID}`)).toBe(`/group/${ID}`);
  });

  test('a link given as a bare path opens its screen', () => {
    expect(open(`/p/${ID}`)).toBe(`/post/${ID}`);
  });

  test('a link-domain link that names nothing opens the app at its start', () => {
    expect(open('https://links.example.com/p/123')).toBe('/');
    expect(open(`https://links.example.com/p/${ID}/comments`)).toBe('/');
    expect(open(`https://example.org/p/${ID}`)).toBe('/');
  });

  test("other links, such as sign-in's return, go on as they came", () => {
    expect(open('creolecommunity-dev://auth/callback?code=abc')).toBe(
      'creolecommunity-dev://auth/callback?code=abc',
    );
    expect(open(`/post/${ID}`)).toBe(`/post/${ID}`);
    expect(open('creolecommunity-dev://auth/callback')).toBe('creolecommunity-dev://auth/callback');
    // Other paths on the app's scheme are not share links and pass through unchanged.
    for (const link of [
      'creolecommunity-dev://home',
      'creolecommunity-dev:///settings/language',
      `creolecommunity-dev://x/${ID}`,
      `creolecommunity-dev://constructor/${ID}`,
    ]) {
      expect(open(link)).toBe(link);
    }
  });

  test('a shared link to a post that is gone opens the post screen, which says so', async () => {
    const path = open(buildShareLink('post', ID));
    await renderRouter({ 'post/[id]': PostScreen }, { initialUrl: path });
    expect(await screen.findByText("This post isn't available")).toBeTruthy();
    expect(screen).toHavePathname(`/post/${ID}`);
    expect(mockRpc).toHaveBeenCalledWith('get_post', { post: ID });
  });
});
