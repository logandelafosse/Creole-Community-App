import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PortalHost } from '@kv/ui/native';
import { useState } from 'react';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { NO_RELATIONSHIP, type Relationship } from '../../index';
import {
  ActorMenu,
  BlockedList,
  FollowButton,
  FollowCounts,
  FollowList,
  MutedList,
} from '../../native';

describe('FollowButton', () => {
  test('follows, follows back and unfollows', async () => {
    const onFollow = jest.fn();
    const onUnfollow = jest.fn();
    const view = await render(
      <FollowButton relationship={NO_RELATIONSHIP} onFollow={onFollow} onUnfollow={onUnfollow} />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Follow' }));
    expect(onFollow).toHaveBeenCalled();

    await view.rerender(
      <FollowButton
        relationship={{ ...NO_RELATIONSHIP, followedBy: true }}
        onFollow={onFollow}
        onUnfollow={onUnfollow}
      />,
    );
    expect(screen.getByRole('button', { name: 'Follow back' })).toBeTruthy();

    await view.rerender(
      <FollowButton
        relationship={{ ...NO_RELATIONSHIP, following: true }}
        onFollow={onFollow}
        onUnfollow={onUnfollow}
      />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Following' }));
    expect(onUnfollow).toHaveBeenCalled();
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('shows nothing while blocking', async () => {
    const view = await render(
      <FollowButton
        relationship={{ ...NO_RELATIONSHIP, blocking: true }}
        onFollow={jest.fn()}
        onUnfollow={jest.fn()}
      />,
    );
    expect(view.toJSON()).toBeNull();
  });
});

function MenuHarness({ start, onBlock }: { start: Relationship; onBlock: () => void }) {
  const [rel, setRel] = useState(start);
  return (
    <>
      <ActorMenu
        open
        onOpenChange={jest.fn()}
        name="Rosa"
        relationship={rel}
        onMute={() => setRel({ ...rel, muting: true })}
        onUnmute={() => setRel({ ...rel, muting: false })}
        onBlock={() => {
          onBlock();
          setRel({ ...rel, blocking: true });
        }}
        onUnblock={() => setRel({ ...rel, blocking: false })}
      />
      <PortalHost />
    </>
  );
}

describe('ActorMenu', () => {
  test('asks before muting, then unmutes', async () => {
    await render(<MenuHarness start={NO_RELATIONSHIP} onBlock={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Mute' }));
    expect(screen.getByText('Mute Rosa?')).toBeTruthy();
    expect(
      screen.getByText(
        "You won't see their posts any more. They aren't told, and you can unmute any time in Settings.",
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('actor-menu-mute-confirm'));
    await fireEvent.press(screen.getByRole('button', { name: 'Unmute' }));
    expect(screen.getByRole('button', { name: 'Mute' })).toBeTruthy();
  });

  test('asks once more before blocking, and can be cancelled', async () => {
    const onBlock = jest.fn();
    const view = await render(<MenuHarness start={NO_RELATIONSHIP} onBlock={onBlock} />);
    await fireEvent.press(screen.getByTestId('actor-menu-block'));
    expect(screen.getByText('Block Rosa?')).toBeTruthy();
    // It says who a block does not hide the member from (0100).
    expect(
      screen.getByText(
        "If you block a moderator or an admin, they can still see your profile and posts. A group's organizers can still see what you post in their group.",
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onBlock).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('actor-menu-block'));
    await fireEvent.press(screen.getByTestId('actor-menu-block-confirm'));
    expect(onBlock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Unblock' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
  });
});

describe('ActorMenu for a page that cannot be muted', () => {
  const source = { ...NO_RELATIONSHIP, canMute: false };

  test('offers Block and no Mute', async () => {
    await render(<MenuHarness start={source} onBlock={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Block' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
  });

  test('offers Unmute to someone who muted it earlier, and no Mute after', async () => {
    await render(<MenuHarness start={{ ...source, muting: true }} onBlock={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unmute' }));
    expect(screen.queryByTestId('actor-menu-mute')).toBeNull();
  });
});

describe('ActorMenu report and ask', () => {
  const base = {
    name: 'Rosa',
    relationship: NO_RELATIONSHIP,
    onMute: jest.fn(),
    onUnmute: jest.fn(),
    onBlock: jest.fn(),
    onUnblock: jest.fn(),
  };

  test('Report closes the menu and hands over to the app', async () => {
    const onReport = jest.fn();
    const onOpenChange = jest.fn();
    await render(
      <>
        <ActorMenu open onOpenChange={onOpenChange} onReport={onReport} {...base} />
        <PortalHost />
      </>,
    );
    await fireEvent.press(screen.getByTestId('actor-menu-report'));
    expect(onReport).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('opens at the Block question and closes on Cancel', async () => {
    const onOpenChange = jest.fn();
    await render(
      <>
        <ActorMenu open onOpenChange={onOpenChange} ask="block" {...base} />
        <PortalHost />
      </>,
    );
    expect(screen.getByText('Block Rosa?')).toBeTruthy();
    expect(screen.queryByTestId('actor-menu-report')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(base.onBlock).not.toHaveBeenCalled();
  });
});

describe('BlockedList', () => {
  test('shows an empty state', async () => {
    await render(<BlockedList items={[]} onUnblock={jest.fn()} />);
    expect(screen.getByText("You haven't blocked anyone")).toBeTruthy();
  });

  test('unblocks by name', async () => {
    const onUnblock = jest.fn();
    await render(
      <BlockedList
        items={[
          { id: 'a', kind: 'member', name: 'Rosa', avatarMediaId: null, since: 't' },
          { id: 'b', kind: 'page', name: null, avatarMediaId: null, since: 't' },
        ]}
        onUnblock={onUnblock}
        busyId="b"
      />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Unblock Rosa' }));
    expect(onUnblock).toHaveBeenCalledWith('a');
    expect(screen.getByText('No name')).toBeTruthy();
  });
});

describe('BlockedList unblock', () => {
  const rosa = { id: 'a', kind: 'member' as const, name: 'Rosa', avatarMediaId: null, since: 't' };

  test('drops the row at once and shows the empty state', async () => {
    await render(<BlockedList items={[rosa]} onUnblock={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unblock Rosa' }));
    expect(screen.queryByText('Rosa')).toBeNull();
    expect(screen.getByText("You haven't blocked anyone")).toBeTruthy();
  });

  test('brings the row back when the unblock fails', async () => {
    let settle: (done: boolean) => void = () => undefined;
    const onUnblock = () => new Promise<boolean>((r) => (settle = r));
    await render(<BlockedList items={[rosa]} onUnblock={onUnblock} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unblock Rosa' }));
    expect(screen.queryByText('Rosa')).toBeNull();
    await act(async () => settle(false));
    expect(screen.getByText('Rosa')).toBeTruthy();
  });

  test('brings the row back when the unblock throws', async () => {
    let fail: (e: Error) => void = () => undefined;
    const onUnblock = () => new Promise<boolean>((_, reject) => (fail = reject));
    await render(<BlockedList items={[rosa]} onUnblock={onUnblock} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unblock Rosa' }));
    await act(async () => fail(new Error('network')));
    expect(screen.getByText('Rosa')).toBeTruthy();
  });

  test('shows a row again when the same actor is blocked again later', async () => {
    const view = await render(<BlockedList items={[rosa]} onUnblock={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unblock Rosa' }));
    await view.rerender(<BlockedList items={[]} onUnblock={jest.fn()} />);
    await view.rerender(<BlockedList items={[rosa]} onUnblock={jest.fn()} />);
    expect(screen.getByText('Rosa')).toBeTruthy();
  });
});

describe('MutedList', () => {
  const rosa = { id: 'a', kind: 'member' as const, name: 'Rosa', avatarMediaId: null, since: 't' };
  const hidden = { ...rosa, id: 'b', name: null };

  test('shows an empty state', async () => {
    await render(<MutedList items={[]} onUnmute={jest.fn()} />);
    expect(screen.getByText("You haven't muted anyone")).toBeTruthy();
  });

  test('unmutes by name, and a row without a name too', async () => {
    const onUnmute = jest.fn();
    const view = await render(<MutedList items={[rosa, hidden]} onUnmute={onUnmute} />);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Unmute Rosa' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Unmute No name' }));
    expect(onUnmute.mock.calls).toEqual([['a'], ['b']]);
    expect(screen.getByText("You haven't muted anyone")).toBeTruthy();
  });

  test('is not empty while there is more to show', async () => {
    const onMore = jest.fn();
    await render(<MutedList items={[rosa]} onUnmute={jest.fn()} onMore={onMore} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Unmute Rosa' }));
    expect(screen.queryByText("You haven't muted anyone")).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Show more' }));
    expect(onMore).toHaveBeenCalled();
  });
});

describe('FollowCounts', () => {
  test('shows both counts and opens each list', async () => {
    const onFollowers = jest.fn();
    const onFollowing = jest.fn();
    const view = await render(
      <FollowCounts
        counts={{ followers: 12, following: 3 }}
        onFollowers={onFollowers}
        onFollowing={onFollowing}
      />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Followers: 12' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Following: 3' }));
    expect(onFollowers).toHaveBeenCalled();
    expect(onFollowing).toHaveBeenCalled();
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
  });
});

describe('FollowList', () => {
  const people = [
    { id: 'a', kind: 'member' as const, name: 'Rosa', avatarMediaId: null, since: '2026-12-02' },
    { id: 'b', kind: 'page' as const, name: null, avatarMediaId: 'm1', since: '2026-12-01' },
  ];

  test('opens a profile and asks for more', async () => {
    const onOpen = jest.fn();
    const onMore = jest.fn();
    await render(
      <FollowList
        items={people}
        emptyTitle="Nobody"
        onOpen={onOpen}
        onMore={onMore}
        avatarUri={() => 'https://cdn/m1'}
      />,
    );
    await fireEvent.press(screen.getByText('Rosa'));
    expect(onOpen).toHaveBeenCalledWith('a');
    expect(screen.getByText('No name')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('follow-list-more'));
    expect(onMore).toHaveBeenCalled();
  });

  test('has no Show more at the end, and an empty state', async () => {
    const view = await render(<FollowList items={people} emptyTitle="Nobody" onOpen={jest.fn()} />);
    expect(screen.queryByTestId('follow-list-more')).toBeNull();
    await view.rerender(<FollowList items={[]} emptyTitle="Nobody" onOpen={jest.fn()} />);
    expect(screen.getByText('Nobody')).toBeTruthy();
  });
});
