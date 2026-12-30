import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { pagesChanged } from '@/actor/changed';
import { EditPage } from '@/actor/EditPage';
import { ProfileView } from '@/actor/ProfileView';
import { Directory } from '@/directory/Directory';
import { setMyProfile } from '@/profile/store';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

type Rpc = (name: string, args: Record<string, unknown>) => unknown;

const pageRow = {
  actor_id: 'p1',
  kind: 'page',
  name: 'Café Kréyòl',
  avatar_media_id: null,
  bio: null,
  place: null,
  languages: null,
  kv_level: null,
  description: 'Coffee and talk',
  organization_type: 'food',
  contact: { phone: '337 555 0100' },
  links: [],
  hours: { sat: '9-1' },
  claimed: false,
};

const card = (id: string, name: string, next: string | null = null) => ({
  actor_id: id,
  name,
  description: null,
  organization_type: 'music',
  claimed: true,
  following: false,
  next_cursor: next,
});

function fakeClient(rpc: Rpc, views: Record<string, () => unknown[]> = {}) {
  const base: Rpc = (name) => {
    if (name === 'follow_counts') return ok([{ followers: 1, following: 0 }]);
    if (name === 'relationship') {
      return ok([{ following: false, followed_by: false, blocking: false, muting: false }]);
    }
    return ok([]);
  };
  const client = {
    rpc: jest.fn(async (name: string, args: Record<string, unknown>) =>
      name === 'follow_counts' || name === 'relationship' ? base(name, args) : rpc(name, args),
    ),
    view: jest.fn(async (name: string) => ok(views[name]?.() ?? [])),
    storage: { publicUrl: (_b: string, path: string) => `https://cdn/${path}` },
  };
  return { client: client as unknown as Client, rpc: client.rpc };
}

const types = () => [
  { code: 'music', sort: 4 },
  { code: 'cultural', sort: 1 },
];

beforeEach(() =>
  setMyProfile({
    actorId: 'a1',
    displayName: 'Ada',
    avatarMediaId: null,
    bio: null,
    place: null,
    languages: [],
    kvLevel: null,
    professions: [],
    setupDone: true,
  }),
);

describe('Directory', () => {
  test('lists pages, filters by type, searches by name, shows more and opens one', async () => {
    const { client, rpc } = fakeClient(
      (_name, args) =>
        ok(
          args.cursor
            ? [card('p3', 'Zydeco Hall')]
            : args.search
              ? [card('p2', 'Bon Temps')]
              : [card('p1', 'Accordion Club', 'p1')],
        ),
      { organization_types: types },
    );
    const onOpenPage = jest.fn();
    await render(<Directory client={client} onOpenPage={onOpenPage} />);
    expect(await screen.findByText('Accordion Club')).toBeTruthy();
    expect(screen.getAllByText('Music').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Type of organization').props.accessibilityRole).toBe(
      'radiogroup',
    );
    expect(screen.getByTestId('directory-type-cultural')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('directory-more'));
    expect(await screen.findByText('Zydeco Hall')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('list_organizations', { cursor: 'p1' });

    await fireEvent.press(screen.getByTestId('directory-type-music'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith('list_organizations', { type: 'music' }),
    );

    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText('Search by name'), 'temps');
    await act(async () => jest.advanceTimersByTime(300));
    jest.useRealTimers();
    expect(await screen.findByText('Bon Temps')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('list_organizations', { type: 'music', search: 'temps' });
    await fireEvent.press(screen.getByText('Bon Temps'));
    expect(onOpenPage).toHaveBeenCalledWith('p2');
    expectAccessible(screen.toJSON() as never);
  });

  test('reads the list again after a page is edited', async () => {
    let name = 'Accordion Club';
    const { client } = fakeClient(() => ok([card('p1', name)]), { organization_types: types });
    await render(<Directory client={client} onOpenPage={jest.fn()} />);
    expect(await screen.findByText('Accordion Club')).toBeTruthy();
    name = 'Accordion Club of Lafayette';
    await act(async () => pagesChanged());
    expect(await screen.findByText('Accordion Club of Lafayette')).toBeTruthy();
  });

  test('says when nothing matches, and retries a failed read', async () => {
    let fail = true;
    const { client } = fakeClient(() => (fail ? err('network') : ok([])));
    await render(<Directory client={client} onOpenPage={jest.fn()} />);
    // The first read starts from a timer; wait for its failure before the server recovers.
    const retry = await screen.findByText('Try again');
    fail = false;
    await fireEvent.press(retry);
    expect(await screen.findByText('No organizations yet.')).toBeTruthy();
  });
});

async function renderPage(client: Client, extra: { onClaim?: () => void } = {}) {
  const props = {
    onEditPage: jest.fn(),
    onPostAsPage: jest.fn(),
    onClaim: extra.onClaim,
  };
  const noop = () => undefined;
  const view = await render(
    <>
      <ProfileView
        client={client}
        actorId="p1"
        onFollowers={noop}
        onFollowing={noop}
        onEdit={noop}
        onOpenPost={noop}
        onOpenGroup={noop}
        onMessage={noop}
        {...props}
      />
      <PortalHost />
    </>,
  );
  return { ...props, view };
}

describe('page view', () => {
  test('shows the details, Follow and Claim, but no editing for a member', async () => {
    const { client } = fakeClient(() => ok([]), { actor_view: () => [pageRow] });
    const onClaim = jest.fn();
    await renderPage(client, { onClaim });
    expect(await screen.findByText('337 555 0100')).toBeTruthy();
    expect(screen.getByText('Saturday')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Follow' })).toBeTruthy();
    expect(screen.queryByTestId('page-edit')).toBeNull();
    await fireEvent.press(screen.getByTestId('page-claim'));
    expect(onClaim).toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });

  test.each([
    ['a claimed page', { claimed: true }],
    ['a page with no organization type', { organization_type: null }],
  ])('%s offers no Claim', async (_, change) => {
    const { client } = fakeClient(() => ok([]), {
      actor_view: () => [{ ...pageRow, ...change }],
    });
    await renderPage(client, { onClaim: jest.fn() });
    expect(await screen.findByText('Coffee and talk')).toBeTruthy();
    expect(screen.queryByTestId('page-claim')).toBeNull();
  });

  test('a manager can edit the page or post as it, and is not offered Follow, Message or More', async () => {
    const { client } = fakeClient(() => ok([]), {
      actor_view: () => [pageRow],
      my_actors: () => [
        { actor_id: 'p1', kind: 'page', name: 'Café Kréyòl', avatar_media_id: null },
      ],
    });
    const props = await renderPage(client);
    await fireEvent.press(await screen.findByTestId('page-edit'));
    await fireEvent.press(screen.getByTestId('page-post-as'));
    expect(props.onEditPage).toHaveBeenCalled();
    expect(props.onPostAsPage).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
    expect(screen.queryByTestId('profile-message')).toBeNull();
    expect(screen.queryByTestId('profile-more')).toBeNull();
    expect(screen.queryByTestId('profile-edit')).toBeNull();
  });
});

describe('EditPage', () => {
  test('saves only what changed, then the open page view shows the edit', async () => {
    let row = pageRow;
    const { client, rpc } = fakeClient(
      (name, args) => {
        if (name === 'update_page') {
          row = { ...row, name: (args.patch as { name: string }).name };
          return ok(null);
        }
        return ok([]);
      },
      { actor_view: () => [row], organization_types: types },
    );
    const page = await renderPage(client);
    expect(await page.view.findByText('Café Kréyòl')).toBeTruthy();
    const onSaved = jest.fn();
    await render(<EditPage client={client} pageId="p1" onSaved={onSaved} />);
    await fireEvent.changeText(await screen.findByLabelText('Name'), 'Café Lafayette');
    await fireEvent.press(screen.getByTestId('page-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith('update_page', {
      page: 'p1',
      patch: { name: 'Café Lafayette' },
    });
    expect(await page.view.findByText('Café Lafayette')).toBeTruthy();
    expectAccessible(screen.toJSON() as never);
  });

  test('shows a refusal in plain words and keeps the draft', async () => {
    const { client } = fakeClient(() => err('forbidden'), {
      actor_view: () => [pageRow],
      organization_types: types,
    });
    const onSaved = jest.fn();
    await render(<EditPage client={client} pageId="p1" onSaved={onSaved} />);
    await fireEvent.changeText(await screen.findByLabelText('Name'), '');
    await fireEvent.press(screen.getByTestId('page-save'));
    expect(await screen.findByText('Enter a name.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Café');
    await fireEvent.press(screen.getByTestId('page-save'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
