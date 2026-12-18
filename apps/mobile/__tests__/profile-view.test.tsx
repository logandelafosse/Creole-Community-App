import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';

import { FollowsView } from '@/actor/FollowsView';
import { ProfileView } from '@/actor/ProfileView';
import { clearAvatarCache, useAvatarUrls } from '@/media/avatars';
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

type View = (name: string) => Promise<unknown>;

function fakeClient(over: { rpc?: Rpc; actor?: unknown[]; myProfile?: View } = {}) {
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
  const view = jest.fn(async (name: string) => {
    if (name === 'actor_view') return ok(over.actor ?? [actorRow]);
    if (name === 'my_profile' && over.myProfile) return over.myProfile(name);
    return ok([]);
  });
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
afterEach(() => jest.restoreAllMocks());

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
    await act(async () => release(ok(null)));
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

  test('unfollow updates the button and the count at once', async () => {
    let release: (v: unknown) => void = noop;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) => {
        if (name === 'unfollow') return new Promise((r) => (release = r));
        if (name === 'relationship') {
          return Promise.resolve(
            ok([{ following: true, followed_by: true, blocking: false, muting: false }]),
          );
        }
        return base(name, args);
      },
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Following' }));
    expect(screen.getByRole('button', { name: 'Follow back' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 3' })).toBeTruthy();
    await act(async () => release(ok(null)));
    expect(rpc).toHaveBeenCalledWith('unfollow', { actor: 'b1' });
  });

  test('a refused unfollow is undone and explained', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) => {
        if (name === 'unfollow') return Promise.resolve(err('rate_limited'));
        if (name === 'relationship') {
          return Promise.resolve(
            ok([{ following: true, followed_by: false, blocking: false, muting: false }]),
          );
        }
        return base(name, args);
      },
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Following' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
  });

  test('my own profile opened before my profile loads never shows Follow', async () => {
    setMyProfile(null);
    let release: (v: unknown) => void = noop;
    const { client } = fakeClient({
      actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }],
      myProfile: () => new Promise((r) => (release = r)),
    });
    await renderProfile(client, 'a1');
    expect(await screen.findByRole('header', { name: 'Ada' })).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-message')).toBeNull();
    expect(screen.queryByTestId('profile-more')).toBeNull();
    release(ok([{ actor_id: 'a1', display_name: 'Ada', languages: [], setup_done: true }]));
    expect(await screen.findByTestId('profile-edit')).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
  });

  test('my own profile still hides Follow when my profile fails to load', async () => {
    setMyProfile(null);
    const { client } = fakeClient({
      actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }],
      myProfile: async () => err('unavailable'),
    });
    await renderProfile(client, 'a1');
    expect(await screen.findByRole('header', { name: 'Ada' })).toBeTruthy();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-more')).toBeNull();
  });

  test('shows the posts and groups sections', async () => {
    const { client } = fakeClient();
    await renderProfile(client);
    expect(await screen.findByRole('header', { name: 'Posts' })).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Groups' })).toBeTruthy();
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

describe('report from a profile', () => {
  test('reports, then offers Block, which still asks first', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByText('Thanks for telling us')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'profile',
      subject_id: 'b1',
      reason: 'spam',
    });
    await fireEvent.press(screen.getByTestId('report-then-block'));
    expect(await screen.findByText('Block Rosa?')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('block', expect.anything());
  });

  test('after report then block and unblock, More opens the plain menu', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-then-block'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block-confirm'));
    await fireEvent.press(await screen.findByTestId('profile-unblock'));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('unblock', { actor: 'b1' }));
    await fireEvent.press(await screen.findByTestId('profile-more'));
    expect(await screen.findByTestId('actor-menu-block')).toBeTruthy();
    expect(screen.queryByText('Block Rosa?')).toBeNull();
  });

  test('reports, then offers Mute, which asks first and then mutes', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-then-mute'));
    expect(await screen.findByText('Mute Rosa?')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('mute', expect.anything());
    await fireEvent.press(screen.getByTestId('actor-menu-mute-confirm'));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('mute', { actor: 'b1' }));
    expect(screen.queryByText('Mute Rosa?')).toBeNull();
    await fireEvent.press(screen.getByTestId('profile-more'));
    expect(await screen.findByRole('button', { name: 'Unmute' })).toBeTruthy();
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

  test('a failed Show more is explained and keeps the list', async () => {
    const page1 = Array.from({ length: 30 }, (_, i) => row(`p${i}`, `2026-12-${30 - i}`));
    const { client } = fakeClient({
      rpc: async (_name, args) => (args.cursor_id ? err('rate_limited') : ok(page1)),
    });
    await render(<FollowsView client={client} actorId="b1" list="followers" onOpen={noop} />);
    await fireEvent.press(await screen.findByTestId('follow-list-more'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Name p0')).toBeTruthy();
    expect(screen.getByTestId('follow-list-more')).toBeTruthy();
  });

  test('an empty following list says so', async () => {
    const { client } = fakeClient({ rpc: async () => ok([]) });
    await render(<FollowsView client={client} actorId="b1" list="following" onOpen={noop} />);
    expect(await screen.findByText('Not following anyone yet')).toBeTruthy();
  });
});

describe('avatar links', () => {
  test('a failed lookup is tried again later, a found one is kept', async () => {
    const mediaRow = { media_id: 'm1', purpose: 'avatar', bucket: 'media', path: 'av/m1' };
    const view = jest
      .fn()
      .mockResolvedValueOnce(err('unavailable'))
      .mockResolvedValue(ok([mediaRow]));
    const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
    const client = { view, storage } as unknown as Client;

    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const first = await renderHook(() => useAvatarUrls(client, ['m1']));
    await waitFor(() => expect(view).toHaveBeenCalledTimes(1));
    expect(first.result.current('m1')).toBeNull();
    await first.unmount();
    // A failed photo waits a short while before it is asked for again.
    now += 60_000;

    const second = await renderHook(() => useAvatarUrls(client, ['m1']));
    await waitFor(() => expect(second.result.current('m1')).toBe('https://cdn/av/m1/thumb.jpg'));
    expect(view).toHaveBeenCalledTimes(2);
    await second.unmount();

    const third = await renderHook(() => useAvatarUrls(client, ['m1']));
    expect(third.result.current('m1')).toBe('https://cdn/av/m1/thumb.jpg');
    expect(view).toHaveBeenCalledTimes(2);
  });
});
