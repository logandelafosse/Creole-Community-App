import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { FollowsView } from '@/actor/FollowsView';
import { ProfileView } from '@/actor/ProfileView';
import { clearAvatarCache } from '@/media/avatars';
import { setMyProfile } from '@/profile/store';

type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const actorRow = {
  actor_id: 'b1',
  kind: 'member',
  name: 'Rosa',
  avatar_media_id: null,
  bio: 'Fiddle player',
  place: 'Mamou',
  languages: ['en'],
  kv_level: null,
  description: null,
  organization_type: null,
  contact: null,
  links: null,
  hours: null,
  claimed: null,
};

function fakeClient(over: { rpc?: Rpc; actor?: unknown[] } = {}) {
  const rpc = jest.fn(
    over.rpc ??
      (async (name: string) => {
        if (name === 'follow_counts') return ok([{ followers: 4, following: 2 }]);
        if (name === 'relationship') {
          return ok([{ following: false, followed_by: true, blocking: false, muting: false }]);
        }
        return ok(null);
      }),
  );
  const view = jest.fn(async (name: string) =>
    name === 'actor_view' ? ok(over.actor ?? [actorRow]) : ok([]),
  );
  const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
  return { client: { rpc, view, storage } as unknown as Client, rpc };
}

const me = {
  actorId: 'a1',
  displayName: 'Ada',
  avatarMediaId: null,
  bio: null,
  place: null,
  languages: [],
  kvLevel: null,
  setupDone: true,
};

const noop = () => undefined;

beforeEach(() => {
  setMyProfile(me);
  clearAvatarCache();
});

function renderProfile(client: Client, actorId = 'b1', onEdit = jest.fn()) {
  return render(
    <>
      <ProfileView
        client={client}
        actorId={actorId}
        onFollowers={noop}
        onFollowing={noop}
        onEdit={onEdit}
      />
      <PortalHost />
    </>,
  );
}

describe('profile', () => {
  test('shows the member, counts, Follow back and a disabled Message', async () => {
    const { client } = fakeClient();
    await renderProfile(client);
    expect(await screen.findByRole('header', { name: 'Rosa' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Follow back' })).toBeTruthy();
    expect(screen.getByTestId('profile-message').props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });

  test('follow updates the button and the count at once', async () => {
    let release: (v: unknown) => void = noop;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) =>
        name === 'follow' ? new Promise((r) => (release = r)) : base(name, args),
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Follow back' }));
    expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 5' })).toBeTruthy();
    release(ok(null));
    expect(rpc).toHaveBeenCalledWith('follow', { actor: 'b1' });
  });

  test('a refused follow is undone and explained', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) =>
        name === 'follow' ? Promise.resolve(err('rate_limited')) : base(name, args),
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Follow back' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
  });

  test('my own profile shows Edit in place of Follow and Message', async () => {
    const { client } = fakeClient({ actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }] });
    const onEdit = jest.fn();
    await renderProfile(client, 'a1', onEdit);
    await fireEvent.press(await screen.findByTestId('profile-edit'));
    expect(onEdit).toHaveBeenCalled();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-message')).toBeNull();
  });

  test('an inactive profile shows the unavailable state', async () => {
    const { client } = fakeClient({ actor: [] });
    await renderProfile(client);
    expect(await screen.findByText("This profile isn't available")).toBeTruthy();
  });

  test('a blocked profile shows the unavailable state', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) => (name === 'follow_counts' ? Promise.resolve(ok([])) : base(name, args)),
    });
    await renderProfile(client);
    expect(await screen.findByText("This profile isn't available")).toBeTruthy();
  });

  test('blocking from the menu shows unavailable with Unblock', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block-confirm'));
    await fireEvent.press(await screen.findByTestId('profile-unblock'));
    expect(rpc).toHaveBeenCalledWith('block', { actor: 'b1' });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('unblock', { actor: 'b1' }));
    expect(await screen.findByRole('header', { name: 'Rosa' })).toBeTruthy();
  });
});

describe('follow lists', () => {
  const row = (id: string, at: string) => ({
    actor_id: id,
    kind: 'member',
    name: `Name ${id}`,
    avatar_media_id: null,
    followed_at: at,
  });

  test('pages with a cursor and opens a profile', async () => {
    const page1 = Array.from({ length: 30 }, (_, i) => row(`p${i}`, `2026-12-${30 - i}`));
    const { client, rpc } = fakeClient({
      rpc: async (_name, args) => ok(args.cursor_id ? [row('last', '2026-11-01')] : page1),
    });
    const onOpen = jest.fn();
    await render(<FollowsView client={client} actorId="b1" list="followers" onOpen={onOpen} />);
    await fireEvent.press(await screen.findByTestId('follow-list-more'));
    expect(await screen.findByText('Name last')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('followers', {
      actor: 'b1',
      page_size: 30,
      cursor_at: '2026-12-1',
      cursor_id: 'p29',
    });
    expect(screen.queryByTestId('follow-list-more')).toBeNull();
    await fireEvent.press(screen.getByText('Name p0'));
    expect(onOpen).toHaveBeenCalledWith('p0');
  });

  test('an empty following list says so', async () => {
    const { client } = fakeClient({ rpc: async () => ok([]) });
    await render(<FollowsView client={client} actorId="b1" list="following" onOpen={noop} />);
    expect(await screen.findByText('Not following anyone yet')).toBeTruthy();
  });
});
